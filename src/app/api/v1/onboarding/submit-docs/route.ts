// ============================================================
// POST /api/v1/onboarding/submit-docs — Submit merchant docs
// Module 7 — Merchant Onboarding
// DEC-001 — Certificate Upload Support
// ============================================================

import { NextRequest, NextResponse } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { verifyAuth, getAuthErrorStatus } from "@/lib/api/verifyAuth";
import { writeAuditLog } from "@/lib/admin/auditLogger";
import { validateFssaiNumber } from "@/lib/onboarding/fssaiValidator";
import { validateGstNumber } from "@/lib/onboarding/gstValidator";
import { getStorage } from "firebase-admin/storage";
import { v4 as uuidv4 } from "uuid";

const MAX_CERT_BYTES = 5 * 1024 * 1024; // 5MB
const CERT_MIME_TO_EXT: Record<string, string> = {
  "application/pdf": "pdf",
  "image/jpeg": "jpg",
  "image/jpg": "jpg",
  "image/png": "png",
};

async function uploadPrivateCertificate(options: {
  bucketName: string;
  merchantId: string;
  certificateType: "fssai" | "gst";
  file: File;
  uploadedByUid: string;
}): Promise<string> {
  const { bucketName, merchantId, certificateType, file, uploadedByUid } = options;
  const ext = CERT_MIME_TO_EXT[file.type];
  if (!ext) {
    throw new Error(`INVALID_FILE_TYPE:${certificateType.toUpperCase()} certificate must be PDF, JPG, or PNG`);
  }
  if (file.size <= 0 || file.size > MAX_CERT_BYTES) {
    throw new Error(`INVALID_FILE_SIZE:${certificateType.toUpperCase()} certificate must be under 5MB`);
  }

  const storagePath = `merchant-certificates/${merchantId}/${certificateType}/${uuidv4()}.${ext}`;
  const buffer = Buffer.from(await file.arrayBuffer());
  const gcsFile = getStorage(getAdminApp()).bucket(bucketName).file(storagePath);

  await gcsFile.save(buffer, {
    contentType: file.type,
    resumable: false,
    metadata: {
      metadata: {
        merchantId,
        certificateType,
        uploadedBy: uploadedByUid,
        uploadedAt: new Date().toISOString(),
        originalFilename: file.name || `${certificateType}.${ext}`,
      },
    },
  });

  return storagePath;
}

export async function POST(request: NextRequest) {
  try {
    const user = await verifyAuth(request);
    const formData = await request.formData();
    
    const merchantId = formData.get("merchantId") as string;
    const fssaiNumber = formData.get("fssaiNumber") as string;
    const gstNumber = formData.get("gstNumber") as string;
    const fssaiCertificate = formData.get("fssaiCertificate") as File;
    const gstCertificate = formData.get("gstCertificate") as File;
    const geoFence = formData.get("geoFence") as string | null;
    const billing = formData.get("billing") as string | null;

    if (!merchantId || merchantId.includes("/") || merchantId.includes("..")) {
      return NextResponse.json({ error: "Valid merchantId is required" }, { status: 400 });
    }

    getAdminApp();
    const db = getFirestore();
    const merchantRef = db.collection("merchants").doc(merchantId);
    const merchantSnap = await merchantRef.get();

    if (!merchantSnap.exists) {
      return NextResponse.json({ error: "Merchant not found" }, { status: 404 });
    }

    const merchantData = merchantSnap.data()!;

    if (merchantData.ownerUid !== user.uid && !user.isSuperAdmin) {
      return NextResponse.json({ error: "Forbidden: You do not own this application" }, { status: 403 });
    }

    if (merchantData.onboardingStatus !== "DRAFT") {
      return NextResponse.json(
        { error: `Cannot submit docs: merchant is in '${merchantData.onboardingStatus}' state` },
        { status: 400 }
      );
    }

    if (!fssaiCertificate || !gstCertificate) {
      return NextResponse.json(
        { error: "Both FSSAI and GST certificates are required" },
        { status: 400 }
      );
    }

    if (fssaiNumber) {
      const fssaiResult = validateFssaiNumber(fssaiNumber);
      if (!fssaiResult.valid) {
        return NextResponse.json(
          { error: `FSSAI validation failed: ${fssaiResult.reason}` },
          { status: 400 }
        );
      }
    }

    if (gstNumber) {
      const gstResult = validateGstNumber(gstNumber);
      if (!gstResult.valid) {
        return NextResponse.json(
          { error: `GST validation failed: ${gstResult.reason}` },
          { status: 400 }
        );
      }
    }

    const bucketName = process.env.NEXT_PUBLIC_FIREBASE_STORAGE_BUCKET;
    if (!bucketName) {
      return NextResponse.json(
        { error: "Storage bucket is not configured" },
        { status: 500 }
      );
    }

    let fssaiStoragePath: string;
    let gstStoragePath: string;
    try {
      fssaiStoragePath = await uploadPrivateCertificate({
        bucketName,
        merchantId,
        certificateType: "fssai",
        file: fssaiCertificate,
        uploadedByUid: user.uid,
      });
      gstStoragePath = await uploadPrivateCertificate({
        bucketName,
        merchantId,
        certificateType: "gst",
        file: gstCertificate,
        uploadedByUid: user.uid,
      });
    } catch (uploadErr: any) {
      const msg = uploadErr?.message || "Certificate upload failed";
      if (msg.startsWith("INVALID_FILE_")) {
        return NextResponse.json({ error: msg.split(":")[1] || msg }, { status: 400 });
      }
      return NextResponse.json({ error: `Certificate upload failed: ${msg}` }, { status: 500 });
    }

    const updateData: Record<string, unknown> = {
      onboardingStatus: "PENDING_VERIFICATION",
      updatedAt: Timestamp.now(),
      fssaiCertificateUrl: fssaiStoragePath,
      gstCertificateUrl: gstStoragePath,
    };

    if (fssaiNumber) updateData.fssaiNumber = fssaiNumber;
    if (gstNumber) updateData.gstNumber = gstNumber;
    if (geoFence) updateData.geoFence = JSON.parse(geoFence);
    if (billing) updateData.billing = JSON.parse(billing);

    await merchantRef.update(updateData);

    await db.collection("storefronts").doc(merchantId).update({
      onboardingStatus: "PENDING_VERIFICATION",
      updatedAt: Timestamp.now(),
    });

    await writeAuditLog({
      actorUid: user.uid,
      action: "onboarding.submit-docs",
      targetPath: `merchants/${merchantId}`,
      beforeState: { onboardingStatus: "DRAFT" },
      afterState: {
        onboardingStatus: "PENDING_VERIFICATION",
        hasFssai: !!fssaiNumber,
        hasGst: !!gstNumber,
        hasFssaiCertificate: true,
        hasGstCertificate: true,
      },
    });

    return NextResponse.json({
      success: true,
      merchantId,
      onboardingStatus: "PENDING_VERIFICATION",
      validations: {
        fssai: fssaiNumber ? validateFssaiNumber(fssaiNumber) : null,
        gst: gstNumber ? validateGstNumber(gstNumber) : null,
      },
    });
  } catch (err: any) {
    console.error("Submit docs error:", err);
    return NextResponse.json(
      { error: err.message || "Internal server error" },
      { status: getAuthErrorStatus(err) }
    );
  }
}
