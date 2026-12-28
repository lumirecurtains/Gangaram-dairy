// ============================================================
// Auth Verification — Gangaram
// Module 8 — Lazy bootstrap pipeline
// Verifies Firebase ID token, bootstraps claims from
// /roleAssignments, defaults missing users to "customer"
// Module 10 — Added in-memory L1 cache for isBanned checks
// ============================================================

import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import { getFirestore, Timestamp } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { NextRequest } from "next/server";

export class AuthError extends Error {
  status: number;
  code?: string;

  constructor(message: string, status: number, code?: string) {
    super(message);
    this.name = "AuthError";
    this.status = status;
    this.code = code;
  }
}

export function getAuthErrorStatus(err: unknown): number {
  if (err instanceof AuthError) {
    return err.status;
  }
  const code = (err as { code?: string; errorInfo?: { code?: string } })?.code
    ?? (err as { errorInfo?: { code?: string } })?.errorInfo?.code;
  if (code === "auth/id-token-revoked" || code === "auth/user-disabled") {
    return 401;
  }
  const message = err instanceof Error ? err.message : "";
  if (message.includes("Forbidden")) {
    return 403;
  }
  if (message.includes("Authorization")) {
    return 401;
  }
  return 500;
}

export interface AuthenticatedUser {
  uid: string;
  phoneNumber?: string;
  displayName?: string;
  isSuperAdmin: boolean;
  isSupportAgent: boolean;
  isHotelAdmin: boolean;
  isMerchantStaff: boolean;
  isRider: boolean;
  merchantId?: string;
}

// Module 10 Scalability: In-memory TTL cache to prevent N+1 Firestore reads for isBanned checks
interface CacheEntry {
  isBanned: boolean;
  expiresAt: number;
}
const BANNED_CACHE = new Map<string, CacheEntry>();
const CACHE_TTL_MS = 60 * 1000; // 1 minute TTL

/**
 * Immediately evicts a user's cached ban status so banning/unbanning takes
 * effect on the very next authenticated request without waiting for TTL (AUD-16b).
 */
export function evictBannedCache(uid: string): void {
  BANNED_CACHE.delete(uid);
}

export async function verifyAuth(request: NextRequest): Promise<AuthenticatedUser> {
  const authHeader = request.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    throw new AuthError("Missing or invalid Authorization header", 401);
  }

  const idToken = authHeader.split("Bearer ")[1];
  getAdminApp();
  const auth = getAuth();

  let decoded: DecodedIdToken;
  try {
    decoded = await auth.verifyIdToken(idToken, true);
  } catch (err: unknown) {
    const code = (err as { code?: string; errorInfo?: { code?: string } })?.code
      ?? (err as { errorInfo?: { code?: string } })?.errorInfo?.code;
    if (code === "auth/id-token-revoked") {
      throw new AuthError("Authorization failed: ID token has been revoked", 401, code);
    }
    if (code === "auth/user-disabled") {
      throw new AuthError("Authorization failed: User account is disabled", 401, code);
    }
    if (typeof code === "string" && code.startsWith("auth/")) {
      throw new AuthError(`Authorization failed: ${code}`, 401, code);
    }
    throw err;
  }

  const db = getFirestore();
  const now = Date.now();

  // Scalability: L1 Cache check for isBanned
  let isBanned = false;
  const cached = BANNED_CACHE.get(decoded.uid);
  
  if (cached && cached.expiresAt > now) {
    isBanned = cached.isBanned;
  } else {
    // Cache miss or expired — fetch from DB
    const userDoc = await db.collection("users").doc(decoded.uid).get();
    isBanned = userDoc.exists ? (userDoc.data()!.isBanned === true) : false;
    BANNED_CACHE.set(decoded.uid, { isBanned, expiresAt: now + CACHE_TTL_MS });
  }

  if (isBanned) {
    throw new AuthError("Forbidden: User is banned", 403);
  }

  const displayName = typeof decoded.name === "string" ? decoded.name : undefined;

  if (decoded.super_admin || decoded.merchant_staff || decoded.hotel_admin || decoded.rider || decoded.support_agent) {
    return {
      uid: decoded.uid,
      phoneNumber: decoded.phone_number,
      displayName,
      isSuperAdmin: !!decoded.super_admin,
      isSupportAgent: !!decoded.support_agent,
      isHotelAdmin: !!decoded.hotel_admin,
      isMerchantStaff: !!decoded.merchant_staff,
      isRider: !!decoded.rider,
      merchantId: decoded.merchantId ? String(decoded.merchantId) : undefined,
    };
  }

  const roleRef = db.collection("roleAssignments").doc(decoded.uid);
  const roleDoc = await roleRef.get();

  let isSuperAdmin = false;
  let isSupportAgent = false;
  let isHotelAdmin = false;
  let isMerchantStaff = false;
  let isRider = false;
  let merchantId: string | undefined;

  if (roleDoc.exists) {
    const data = roleDoc.data()!;
    isSuperAdmin = !!data.super_admin;
    isSupportAgent = !!data.support_agent;
    isHotelAdmin = !!data.hotel_admin;
    isMerchantStaff = !!data.merchant_staff;
    isRider = !!data.rider;
    merchantId = data.merchantId ? String(data.merchantId) : undefined;
  } else {
    await roleRef.set({
      grantedBy: "system-lazy-bootstrap",
      grantedAt: Timestamp.now(),
    });
  }

  const claims: Record<string, any> = { 
    super_admin: isSuperAdmin,
    support_agent: isSupportAgent,
    hotel_admin: isHotelAdmin,
    merchant_staff: isMerchantStaff,
    rider: isRider
  };
  if (merchantId) {
    claims.merchantId = merchantId;
  }
  await auth.setCustomUserClaims(decoded.uid, claims);

  return {
    uid: decoded.uid,
    phoneNumber: decoded.phone_number,
    displayName,
    isSuperAdmin,
    isSupportAgent,
    isHotelAdmin,
    isMerchantStaff,
    isRider,
    merchantId,
  };
}

export async function requireSuperAdmin(request: NextRequest): Promise<AuthenticatedUser> {
  const user = await verifyAuth(request);
  if (!user.isSuperAdmin) {
    throw new AuthError("Forbidden: super_admin access required", 403);
  }
  return user;
}
