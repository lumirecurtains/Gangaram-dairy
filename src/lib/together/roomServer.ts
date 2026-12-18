// ============================================================
// /together — Batch 2 Zero-Login Shared Room Server Core
// Cryptographic capability tokens, fail-closed Spark guardrails,
// transactional mutations, 5-swipe batching, zero polling.
// ============================================================

import * as crypto from "crypto";
import { getFirestore, Timestamp, FieldValue, type Firestore } from "firebase-admin/firestore";
import { getAdminApp } from "@/lib/firebaseAdmin";
import type { NextRequest } from "next/server";

export const MAX_ROOM_GUESTS = 4;
export const MAX_ROOM_ACTIONS = 30;
export const ROOM_TTL_MS = 45 * 60 * 1000; // 45 minutes server-enforced logical expiry
export const SWIPE_BATCH_SIZE = 5;
export const MAX_GUEST_NAME_LENGTH = 32;
export const MAX_GLOBAL_ROOMS_PER_HOUR_DEFAULT = 60;
export const MAX_IP_ROOMS_PER_HOUR_DEFAULT = 5;

export interface RoomMemberStored {
  guestId: string;
  displayName: string;
  role: "host" | "guest";
  tokenHash: string;
  joinedAt: Timestamp;
}

export interface RoomSelectionItemStored {
  selectionKey: string;
  guestId: string;
  itemId: string;
  name: string;
  ourPrice: number;
  qty: number;
  copiedFromGuestId: string | null;
  updatedAt: Timestamp;
}

export interface TogetherRoomDoc {
  merchantId: string;
  merchantName: string;
  joinTokenHash: string;
  members: Record<string, RoomMemberStored>;
  memberCount: number;
  items: Record<string, RoomSelectionItemStored>;
  swipes: Record<string, Record<string, "like" | "pass">>;
  matches: string[];
  processedActionIds: string[];
  version: number;
  actionCount: number;
  createdAt: Timestamp;
  updatedAt: Timestamp;
  expiresAt: Timestamp;
  ttlAt: Timestamp;
}

export interface SanitizedRoomMember {
  guestId: string;
  displayName: string;
  role: "host" | "guest";
  joinedAt: string;
}

export interface SanitizedRoomItem {
  selectionKey: string;
  guestId: string;
  itemId: string;
  name: string;
  ourPrice: number;
  qty: number;
  copiedFromGuestId: string | null;
}

export interface SanitizedTogetherRoom {
  roomId: string;
  merchantId: string;
  merchantName: string;
  members: SanitizedRoomMember[];
  memberCount: number;
  maxGuests: number;
  items: SanitizedRoomItem[];
  mySwipes: Record<string, "like" | "pass">;
  matches: string[];
  version: number;
  actionCount: number;
  maxActions: number;
  createdAt: string;
  expiresAt: string;
}

export class TogetherRoomError extends Error {
  status: number;
  code: string;

  constructor(message: string, status: number, code: string) {
    super(message);
    this.name = "TogetherRoomError";
    this.status = status;
    this.code = code;
  }
}

export function isTogetherEnabled(): boolean {
  const raw = (process.env.TOGETHER_ENABLED ?? "true").trim().toLowerCase();
  if (raw === "false" || raw === "0" || raw === "off" || raw === "no") {
    return false;
  }
  return true;
}

export function assertTogetherEnabled(): void {
  if (!isTogetherEnabled()) {
    throw new TogetherRoomError(
      "Together Rooms are temporarily disabled.",
      503,
      "TOGETHER_DISABLED"
    );
  }
}

export function sha256Hex(input: string): string {
  return crypto.createHash("sha256").update(input, "utf8").digest("hex");
}

export function timingSafeHashEquals(candidateHash: string, storedHash: string): boolean {
  if (
    typeof candidateHash !== "string" ||
    typeof storedHash !== "string" ||
    candidateHash.length !== 64 ||
    storedHash.length !== 64
  ) {
    return false;
  }
  const a = Buffer.from(candidateHash, "hex");
  const b = Buffer.from(storedHash, "hex");
  if (a.length !== 32 || b.length !== 32) return false;
  return crypto.timingSafeEqual(a, b);
}

export function generateRoomId(): string {
  return crypto.randomBytes(12).toString("base64url");
}

export function generateCapabilityToken(): string {
  return crypto.randomBytes(24).toString("base64url");
}

export function generateGuestId(): string {
  return `g_${crypto.randomBytes(8).toString("hex")}`;
}

export function hashGuestCapability(roomId: string, guestId: string, guestSecret: string): string {
  return sha256Hex(`together-guest:${roomId}:${guestId}:${guestSecret}`);
}

export function hashJoinCapability(roomId: string, joinToken: string): string {
  return sha256Hex(`together-join:${roomId}:${joinToken}`);
}

export function sanitizeDisplayName(raw: unknown, fallback: string): string {
  if (typeof raw !== "string") return fallback;
  const cleaned = raw
    .replace(/[\u0000-\u001f\u007f<>]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_GUEST_NAME_LENGTH);
  return cleaned || fallback;
}

export function validateActionId(raw: unknown): string {
  if (typeof raw !== "string" || !/^[A-Za-z0-9_-]{12,100}$/.test(raw.trim())) {
    throw new TogetherRoomError(
      "A valid actionId (12-100 URL-safe characters) is required.",
      400,
      "INVALID_ACTION_ID"
    );
  }
  return raw.trim();
}

export function validateRoomIdFormat(roomId: unknown): string {
  if (typeof roomId !== "string" || !/^[A-Za-z0-9_-]{12,64}$/.test(roomId)) {
    throw new TogetherRoomError("Invalid room ID.", 400, "INVALID_ROOM_ID");
  }
  return roomId;
}

export function extractGuestCredentials(request: NextRequest): {
  guestId: string;
  guestToken: string;
} {
  const guestId = request.headers.get("x-together-guest-id")?.trim() ?? "";
  const guestToken = request.headers.get("x-together-guest-token")?.trim() ?? "";
  if (!guestId || !guestToken || guestId.length > 64 || guestToken.length > 128) {
    throw new TogetherRoomError("Missing guest room credentials.", 401, "MISSING_GUEST_AUTH");
  }
  return { guestId, guestToken };
}

export function extractClientIp(request: NextRequest): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp;
  return "unknown";
}

function getPositiveEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function getHourlyBucketKey(nowMs: number): string {
  const d = new Date(nowMs);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(d.getUTCDate()).padStart(2, "0");
  const hh = String(d.getUTCHours()).padStart(2, "0");
  return `${yyyy}${mm}${dd}${hh}`;
}

// L1 per-instance pre-filter (reduces Firestore reads during local bursts, never trusted alone)
const localIpBurst = new Map<string, { bucket: string; count: number }>();

export function resetLocalRateLimitCacheForTests(): void {
  localIpBurst.clear();
}

/**
 * Authoritative two-layer fail-closed Spark quota guardrail for unauthenticated room creation:
 * 1. Global hourly cap (`rateLimitCounters/together_global_rooms_<YYYYMMDDHH>`), default 60/hr.
 * 2. Per-IP hourly cap (`rateLimitCounters/together_ip_<hash16>_<YYYYMMDDHH>`), default 5/hr.
 * Max Firestore cost per allowed creation: 2 reads + 2 writes; 0 extra writes when blocked.
 * Always fails CLOSED if Firestore is unavailable.
 */
export async function enforceRoomCreationQuota(
  db: Firestore,
  clientIp: string,
  nowMs: number = Date.now()
): Promise<void> {
  const globalLimit = getPositiveEnvInt(
    "TOGETHER_MAX_ROOMS_PER_HOUR",
    MAX_GLOBAL_ROOMS_PER_HOUR_DEFAULT
  );
  const ipLimit = getPositiveEnvInt(
    "TOGETHER_MAX_ROOMS_PER_IP_HOUR",
    MAX_IP_ROOMS_PER_HOUR_DEFAULT
  );
  const bucket = getHourlyBucketKey(nowMs);
  const ipHash = sha256Hex(`together-ip:${clientIp}`).slice(0, 16);

  // Fast L1 burst reject before hitting Firestore
  const cached = localIpBurst.get(ipHash);
  if (cached && cached.bucket === bucket && cached.count >= ipLimit) {
    throw new TogetherRoomError(
      "Too many rooms created from your network. Please try again later.",
      429,
      "IP_ROOM_RATE_LIMITED"
    );
  }

  const globalRef = db.collection("rateLimitCounters").doc(`together_global_rooms_${bucket}`);
  const ipRef = db.collection("rateLimitCounters").doc(`together_ip_${ipHash}_${bucket}`);
  const nowTs = Timestamp.fromMillis(nowMs);
  const ttlAt = Timestamp.fromMillis(nowMs + 2 * 60 * 60 * 1000);

  try {
    await db.runTransaction(async (tx) => {
      const [globalSnap, ipSnap] = await Promise.all([tx.get(globalRef), tx.get(ipRef)]);
      const globalCount = globalSnap.exists ? Number(globalSnap.data()?.count ?? 0) : 0;
      if (globalCount >= globalLimit) {
        throw new TogetherRoomError(
          "Together Rooms are temporarily busy. Please try again shortly.",
          429,
          "GLOBAL_ROOM_CAP_REACHED"
        );
      }

      const ipCount = ipSnap.exists ? Number(ipSnap.data()?.count ?? 0) : 0;
      if (ipCount >= ipLimit) {
        throw new TogetherRoomError(
          "Too many rooms created from your network. Please try again later.",
          429,
          "IP_ROOM_RATE_LIMITED"
        );
      }

      if (globalSnap.exists) {
        tx.update(globalRef, { count: FieldValue.increment(1), updatedAt: nowTs });
      } else {
        tx.set(globalRef, {
          count: 1,
          endpoint: "together:room-create-global",
          bucket,
          createdAt: nowTs,
          updatedAt: nowTs,
          ttlAt,
        });
      }

      if (ipSnap.exists) {
        tx.update(ipRef, { count: FieldValue.increment(1), updatedAt: nowTs });
      } else {
        tx.set(ipRef, {
          count: 1,
          endpoint: "together:room-create-ip",
          ipHash,
          bucket,
          createdAt: nowTs,
          updatedAt: nowTs,
          ttlAt,
        });
      }
    });

    const nextCount = cached && cached.bucket === bucket ? cached.count + 1 : 1;
    localIpBurst.set(ipHash, { bucket, count: nextCount });
  } catch (err) {
    if (err instanceof TogetherRoomError) {
      if (err.code === "IP_ROOM_RATE_LIMITED") {
        localIpBurst.set(ipHash, { bucket, count: ipLimit });
      }
      throw err;
    }
    console.error("Together room creation quota check failed closed:", err);
    throw new TogetherRoomError(
      "Unable to verify room quota right now. Please try again later.",
      503,
      "QUOTA_CHECK_FAILED"
    );
  }
}

export function isRoomExpired(room: Pick<TogetherRoomDoc, "expiresAt">, nowMs: number = Date.now()): boolean {
  const expiresMs =
    typeof room.expiresAt?.toMillis === "function"
      ? room.expiresAt.toMillis()
      : Number((room.expiresAt as unknown as { seconds?: number })?.seconds ?? 0) * 1000;
  return !Number.isFinite(expiresMs) || expiresMs <= nowMs;
}

export function assertGuestAuthorized(
  roomId: string,
  room: TogetherRoomDoc,
  guestId: string,
  guestToken: string
): RoomMemberStored {
  const member = room.members?.[guestId];
  if (!member) {
    throw new TogetherRoomError("Guest is not a member of this room.", 403, "NOT_ROOM_MEMBER");
  }
  const candidateHash = hashGuestCapability(roomId, guestId, guestToken);
  if (!timingSafeHashEquals(candidateHash, member.tokenHash)) {
    throw new TogetherRoomError("Invalid guest room credential.", 403, "INVALID_GUEST_TOKEN");
  }
  return member;
}

/**
 * Computes item matches: an item is a match ONLY when at least 2 distinct room members liked it.
 */
export function computeRoomMatches(swipes: Record<string, Record<string, "like" | "pass">>): string[] {
  const likeCountByItem = new Map<string, Set<string>>();
  for (const [guestId, guestSwipes] of Object.entries(swipes ?? {})) {
    if (!guestSwipes || typeof guestSwipes !== "object") continue;
    for (const [itemId, decision] of Object.entries(guestSwipes)) {
      if (decision !== "like") continue;
      let voters = likeCountByItem.get(itemId);
      if (!voters) {
        voters = new Set<string>();
        likeCountByItem.set(itemId, voters);
      }
      voters.add(guestId);
    }
  }
  return Array.from(likeCountByItem.entries())
    .filter(([, voters]) => voters.size >= 2)
    .map(([itemId]) => itemId)
    .sort();
}

function toIsoString(ts: Timestamp | { toMillis?: () => number; seconds?: number } | undefined): string {
  if (!ts) return new Date(0).toISOString();
  const ms = typeof ts.toMillis === "function" ? ts.toMillis() : Number(ts.seconds ?? 0) * 1000;
  return new Date(Number.isFinite(ms) ? ms : 0).toISOString();
}

/**
 * Strips all capability hashes and internal replay state before returning room data to a guest.
 */
export function serializeRoomForGuest(
  roomId: string,
  room: TogetherRoomDoc,
  callerGuestId: string
): SanitizedTogetherRoom {
  const members: SanitizedRoomMember[] = Object.values(room.members ?? {})
    .map((m) => ({
      guestId: m.guestId,
      displayName: m.displayName,
      role: m.role,
      joinedAt: toIsoString(m.joinedAt),
    }))
    .sort((a, b) => a.joinedAt.localeCompare(b.joinedAt));

  const items: SanitizedRoomItem[] = Object.values(room.items ?? {})
    .map((item) => ({
      selectionKey: item.selectionKey,
      guestId: item.guestId,
      itemId: item.itemId,
      name: item.name,
      ourPrice: item.ourPrice,
      qty: item.qty,
      copiedFromGuestId: item.copiedFromGuestId ?? null,
    }))
    .sort((a, b) => a.selectionKey.localeCompare(b.selectionKey));

  return {
    roomId,
    merchantId: room.merchantId,
    merchantName: room.merchantName,
    members,
    memberCount: members.length,
    maxGuests: MAX_ROOM_GUESTS,
    items,
    mySwipes: { ...(room.swipes?.[callerGuestId] ?? {}) },
    matches: Array.isArray(room.matches) ? [...room.matches] : [],
    version: Number(room.version ?? 1),
    actionCount: Number(room.actionCount ?? 0),
    maxActions: MAX_ROOM_ACTIONS,
    createdAt: toIsoString(room.createdAt),
    expiresAt: toIsoString(room.expiresAt),
  };
}

export function getTogetherDb(): Firestore {
  getAdminApp();
  return getFirestore();
}

export const NO_STORE_HEADERS = {
  "Cache-Control": "no-store, no-cache, must-revalidate, private",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow, noarchive",
} as const;
