// ============================================================
// /together — Batch 2 Zero-Login Shared Room Server Core
// Cryptographic capability tokens, fail-closed Spark guardrails,
// transactional mutations, 5-swipe batching, zero polling.
// ============================================================

import * as crypto from "crypto";
import { getFirestore, Timestamp, type Firestore } from "firebase-admin/firestore";
import { NextResponse, type NextRequest } from "next/server";
import { getAdminApp } from "@/lib/firebaseAdmin";
import { extractTrustedClientIp } from "@/lib/security/clientIp";
import {
  enforceAtomicRateLimit,
  resetAtomicL1CacheForTests,
} from "@/lib/security/rateLimiter";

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
  joinKeyHash?: string;
  recoveryTokenHash?: string;
  recoveryExpiresAt?: Timestamp;
  recoveryGeneration?: number;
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
  closedAt?: Timestamp | null;
  closedBy?: string | null;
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
  closedAt?: string | null;
}

export class TogetherRoomError extends Error {
  status: number;
  code: string;
  retryAfterSeconds?: number;
  extraPayload?: Record<string, unknown>;
  details?: Record<string, unknown>;

  constructor(
    message: string,
    status: number,
    code: string,
    retryAfterSeconds?: number,
    extraPayload?: Record<string, unknown>,
    details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "TogetherRoomError";
    this.status = status;
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
    this.extraPayload = extraPayload;
    this.details = details;
  }
}

export function buildTogetherErrorResponse(err: TogetherRoomError): NextResponse {
  const headers: Record<string, string> = { ...NO_STORE_HEADERS };
  let retryAfter: number | undefined;
  if (typeof err.retryAfterSeconds === "number" && Number.isFinite(err.retryAfterSeconds)) {
    retryAfter = Math.max(1, Math.ceil(err.retryAfterSeconds));
    headers["Retry-After"] = String(retryAfter);
  } else if (err.status === 429) {
    retryAfter = 1;
    headers["Retry-After"] = "1";
  }

  return NextResponse.json(
    {
      error: err.message,
      code: err.code,
      ...(retryAfter !== undefined ? { retryAfterSeconds: retryAfter } : {}),
      ...(err.extraPayload ?? {}),
      ...(err.details ?? {}),
    },
    { status: err.status, headers }
  );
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

export function generateRecoveryToken(): string {
  return crypto.randomBytes(32).toString("base64url");
}

export function generateGuestId(): string {
  return `g_${crypto.randomBytes(8).toString("hex")}`;
}

export const CLIENT_JOIN_KEY_REGEX = /^[A-Za-z0-9_-]{32,128}$/;

export function isValidClientJoinKey(raw: unknown): raw is string {
  return typeof raw === "string" && CLIENT_JOIN_KEY_REGEX.test(raw);
}

export function hashGuestCapability(roomId: string, guestId: string, guestSecret: string): string {
  return sha256Hex(`together-guest:${roomId}:${guestId}:${guestSecret}`);
}

export function hashJoinCapability(roomId: string, joinToken: string): string {
  return sha256Hex(`together-join:${roomId}:${joinToken}`);
}

export function hashClientJoinKey(roomId: string, clientJoinKey: string): string {
  return sha256Hex(`together-joinkey:${roomId}:${clientJoinKey}`);
}

export function hashRecoveryCapability(
  roomId: string,
  guestId: string,
  recoveryToken: string
): string {
  return sha256Hex(`together-recovery:${roomId}:${guestId}:${recoveryToken}`);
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

export function extractClientIp(request: NextRequest | Request): string | null {
  const res = extractTrustedClientIp(request, {
    endpoint: "together:rooms:create",
    warnOnMissing: false,
  });
  return res.kind === "ip" ? res.ip : null;
}

function getPositiveEnvInt(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

export function resetLocalRateLimitCacheForTests(): void {
  resetAtomicL1CacheForTests();
}

/**
 * Globally authoritative fail-closed room creation quota guardrail (TWP-005, AUD-03/09/12/14).
 * Delegates to `enforceAtomicRateLimit` (`together:rooms:create`, K=1 global 60/hr, per-IP 5/hr,
 * missing-IP `anon_global` 5/hr) while honoring `TOGETHER_MAX_ROOMS_PER_HOUR` and
 * `TOGETHER_MAX_ROOMS_PER_IP_HOUR` env overrides.
 */
export async function enforceRoomCreationQuota(
  db: Firestore,
  request: NextRequest | Request,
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

  const rl = await enforceAtomicRateLimit({
    request,
    scope: "together:rooms:create",
    globalLimit,
    subjectLimit: ipLimit,
    anonGlobalLimit: Math.min(5, ipLimit),
    db,
    nowMs,
  });

  if (!rl.allowed) {
    throw new TogetherRoomError(
      rl.error,
      rl.status,
      rl.code,
      rl.retryAfterSeconds ?? undefined
    );
  }
}

export function isRoomClosed(room: Pick<TogetherRoomDoc, "closedAt">): boolean {
  return Boolean(room.closedAt);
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
    ...(room.closedAt ? { closedAt: toIsoString(room.closedAt) } : {}),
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
