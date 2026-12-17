// ============================================================
// Kitchen Phase 1 Batch 2 (KIT-013) — Browser-Side KOT PDF Generator
// Uses installed `jspdf` with zero external services or recurring cost.
// Strictly excludes customer phone, address, and financial/payment data.
// ============================================================

import { jsPDF } from "jspdf";
import type { Order, OrderPriorityTier } from "@/lib/firestoreSchema";
import { normalizePriorityTier } from "@/lib/dispatch/priority";

export interface KotSlipItem {
  name: string;
  qty: number;
  cookingNotes: string | null;
}

export interface KotSlipData {
  orderCode: string;
  orderId: string;
  branchName: string | null;
  statusLabel: string;
  priorityTier: OrderPriorityTier;
  assignedChefName: string | null;
  createdAtText: string;
  acceptedAtText: string | null;
  orderNotes: string | null;
  items: KotSlipItem[];
}

function formatKotTimestamp(raw: unknown): string | null {
  if (!raw) return null;
  let date: Date | null = null;
  if (raw instanceof Date) {
    date = raw;
  } else if (typeof (raw as { toDate?: () => Date })?.toDate === "function") {
    date = (raw as { toDate: () => Date }).toDate();
  } else if (typeof (raw as { toMillis?: () => number })?.toMillis === "function") {
    date = new Date((raw as { toMillis: () => number }).toMillis());
  } else if (typeof (raw as { seconds?: number })?.seconds === "number") {
    date = new Date((raw as { seconds: number }).seconds * 1000);
  } else if (typeof (raw as { _seconds?: number })?._seconds === "number") {
    date = new Date((raw as { _seconds: number })._seconds * 1000);
  } else if (typeof raw === "number" && Number.isFinite(raw)) {
    date = new Date(raw);
  } else if (typeof raw === "string") {
    const parsed = Date.parse(raw);
    if (!Number.isNaN(parsed)) date = new Date(parsed);
  }
  if (!date || Number.isNaN(date.getTime())) return null;
  return date.toLocaleString("en-IN", {
    day: "2-digit",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
  });
}

/**
 * Projects strictly kitchen-operational fields onto a KOT payload.
 * Excludes grandTotal, item prices, deliveryAddress, customerPhone, and payment IDs.
 */
export function buildKotSlipData(
  order: Pick<
    Order,
    | "status"
    | "items"
    | "orderNotes"
    | "createdAt"
    | "acceptedAt"
    | "priorityTier"
    | "assignedChefName"
  > & { id: string },
  branchName?: string | null
): KotSlipData {
  const cleanBranch =
    typeof branchName === "string" && branchName.trim().length > 0
      ? branchName.trim()
      : null;

  const items: KotSlipItem[] = (Array.isArray(order.items) ? order.items : []).map((item) => ({
    name: String(item.name ?? "Item"),
    qty: Number(item.qty ?? 1),
    cookingNotes:
      typeof item.cookingNotes === "string" && item.cookingNotes.trim().length > 0
        ? item.cookingNotes.trim()
        : null,
  }));

  return {
    orderCode: `#${order.id.slice(-8).toUpperCase()}`,
    orderId: order.id,
    branchName: cleanBranch,
    statusLabel: String(order.status || "paid").replace(/_/g, " ").toUpperCase(),
    priorityTier: normalizePriorityTier(order.priorityTier),
    assignedChefName:
      typeof order.assignedChefName === "string" && order.assignedChefName.trim().length > 0
        ? order.assignedChefName.trim()
        : null,
    createdAtText: formatKotTimestamp(order.createdAt) ?? "Unknown time",
    acceptedAtText: formatKotTimestamp(order.acceptedAt),
    orderNotes:
      typeof order.orderNotes === "string" && order.orderNotes.trim().length > 0
        ? order.orderNotes.trim()
        : null,
    items,
  };
}

/**
 * Generates an 80mm thermal-friendly KOT PDF in the browser using jsPDF.
 */
export function createKotPdfDocument(
  order: Parameters<typeof buildKotSlipData>[0],
  branchName?: string | null
): { doc: jsPDF; data: KotSlipData; filename: string } {
  const data = buildKotSlipData(order, branchName);
  // 80mm thermal receipt width; generous height for multi-item tickets
  const estimatedHeight = Math.max(120, 75 + data.items.length * 14 + (data.orderNotes ? 20 : 0));
  const doc = new jsPDF({
    orientation: "portrait",
    unit: "mm",
    format: [80, estimatedHeight],
  });

  let y = 10;
  const left = 6;
  const maxWidth = 68;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.text("KITCHEN ORDER TICKET (KOT)", 40, y, { align: "center" });
  y += 6;

  if (data.branchName) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(9);
    doc.text(data.branchName, 40, y, { align: "center" });
    y += 5;
  }

  doc.setLineWidth(0.3);
  doc.line(left, y, 74, y);
  y += 5;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(13);
  doc.text(`ORDER ${data.orderCode}`, left, y);
  if (data.priorityTier !== "NORMAL") {
    doc.setFontSize(10);
    doc.text(`[${data.priorityTier}]`, 74, y, { align: "right" });
  }
  y += 5;

  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.text(`Status: ${data.statusLabel}`, left, y);
  y += 4;
  doc.text(`Placed: ${data.createdAtText}`, left, y);
  y += 4;
  if (data.acceptedAtText) {
    doc.text(`Accepted: ${data.acceptedAtText}`, left, y);
    y += 4;
  }
  if (data.assignedChefName) {
    doc.text(`Chef: ${data.assignedChefName}`, left, y);
    y += 4;
  }

  doc.line(left, y, 74, y);
  y += 5;

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.text("ITEMS", left, y);
  y += 5;

  for (const item of data.items) {
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9.5);
    const itemLines = doc.splitTextToSize(`${item.qty} x ${item.name}`, maxWidth) as string[];
    doc.text(itemLines, left, y);
    y += itemLines.length * 4.5;

    if (item.cookingNotes) {
      doc.setFont("helvetica", "italic");
      doc.setFontSize(8.5);
      const noteLines = doc.splitTextToSize(`* ${item.cookingNotes}`, maxWidth - 3) as string[];
      doc.text(noteLines, left + 3, y);
      y += noteLines.length * 4;
    }
    y += 1.5;
  }

  if (data.orderNotes) {
    doc.line(left, y, 74, y);
    y += 5;
    doc.setFont("helvetica", "bold");
    doc.setFontSize(9);
    doc.text("KITCHEN NOTES:", left, y);
    y += 4.5;
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8.5);
    const notesLines = doc.splitTextToSize(data.orderNotes, maxWidth) as string[];
    doc.text(notesLines, left, y);
    y += notesLines.length * 4;
  }

  const filename = `KOT-${order.id.slice(-8).toUpperCase()}.pdf`;
  return { doc, data, filename };
}

/**
 * Triggers a browser download of the generated KOT PDF slip.
 */
export function downloadKotPdf(
  order: Parameters<typeof buildKotSlipData>[0],
  branchName?: string | null
): string {
  const { doc, filename } = createKotPdfDocument(order, branchName);
  doc.save(filename);
  return filename;
}
