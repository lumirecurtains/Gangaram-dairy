import React from "react";

export type ProfileAvatarId =
  | "initial"
  | "chef"
  | "sweet"
  | "chai"
  | "royal"
  | "lotus";

export interface ProfileAvatarPreset {
  id: ProfileAvatarId;
  label: string;
  bgLight: string;
  accent: string;
}

export const PROFILE_AVATAR_PRESETS: readonly ProfileAvatarPreset[] = [
  { id: "initial", label: "Classic Initial", bgLight: "#F6EFE6", accent: "#BC340E" },
  { id: "chef", label: "Halwai Chef", bgLight: "#FFF1E6", accent: "#BC340E" },
  { id: "sweet", label: "Mithai Box", bgLight: "#FEF3C7", accent: "#9A4407" },
  { id: "chai", label: "Kulhad Chai", bgLight: "#ECFDF5", accent: "#146C32" },
  { id: "royal", label: "Heritage Crown", bgLight: "#EEF2FF", accent: "#3730A3" },
  { id: "lotus", label: "Lotus Bloom", bgLight: "#FDF2F8", accent: "#9D174D" },
] as const;

const AVATAR_STORAGE_PREFIX = "gangaram_profile_avatar_";
const VALID_AVATAR_IDS = new Set<string>(PROFILE_AVATAR_PRESETS.map((p) => p.id));

export function isValidProfileAvatarId(value: unknown): value is ProfileAvatarId {
  return typeof value === "string" && VALID_AVATAR_IDS.has(value);
}

export function readProfileAvatarId(
  uid: string | null | undefined,
  storage?: Pick<Storage, "getItem"> | null
): ProfileAvatarId {
  if (!uid) return "initial";
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return "initial";
  try {
    const raw = target.getItem(`${AVATAR_STORAGE_PREFIX}${uid}`);
    return isValidProfileAvatarId(raw) ? raw : "initial";
  } catch {
    return "initial";
  }
}

export function writeProfileAvatarId(
  uid: string | null | undefined,
  avatarId: ProfileAvatarId,
  storage?: Pick<Storage, "setItem"> | null
): void {
  if (!uid) return;
  const target =
    storage ?? (typeof window !== "undefined" ? window.localStorage : null);
  if (!target) return;
  try {
    target.setItem(`${AVATAR_STORAGE_PREFIX}${uid}`, avatarId);
  } catch {
    // Ignore storage quota or private-mode restriction
  }
}

export function ProfileAvatarArtwork({
  avatarId,
  initial,
}: {
  avatarId: ProfileAvatarId;
  initial: string;
}) {
  switch (avatarId) {
    case "chef":
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full" aria-hidden="true">
          <rect width="80" height="80" rx="40" fill="#FFF1E6" />
          <circle cx="40" cy="48" r="14" fill="#F2B880" />
          <path d="M23 40c-2-10 5-17 17-17s19 7 17 17H23z" fill="#FFFFFF" stroke="#BC340E" strokeWidth="2.5" />
          <rect x="27" y="36" width="26" height="6" rx="2" fill="#BC340E" />
          <circle cx="35" cy="48" r="1.8" fill="#2A1D18" />
          <circle cx="45" cy="48" r="1.8" fill="#2A1D18" />
          <path d="M36 54c2.2 2.2 5.8 2.2 8 0" stroke="#2A1D18" strokeWidth="2" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "sweet":
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full" aria-hidden="true">
          <rect width="80" height="80" rx="40" fill="#FEF3C7" />
          <circle cx="40" cy="42" r="19" fill="#F59E0B" />
          <circle cx="40" cy="42" r="14" fill="#FBBF24" />
          <path d="M34 38c3-3 9-3 12 0" stroke="#9A4407" strokeWidth="2.5" strokeLinecap="round" fill="none" />
          <circle cx="35" cy="44" r="1.8" fill="#78350F" />
          <circle cx="45" cy="44" r="1.8" fill="#78350F" />
          <path d="M36 49c2.2 2 5.8 2 8 0" stroke="#78350F" strokeWidth="2" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "chai":
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full" aria-hidden="true">
          <rect width="80" height="80" rx="40" fill="#ECFDF5" />
          <path d="M27 33h26l-3.5 23a4 4 0 0 1-4 3.5H34.5a4 4 0 0 1-4-3.5L27 33z" fill="#C26D3A" />
          <ellipse cx="40" cy="33" rx="13" ry="3.5" fill="#7C3F1D" />
          <path d="M33 23c0-3 3-4 2-7M40 22c0-3 3-4 2-7M47 23c0-3 3-4 2-7" stroke="#146C32" strokeWidth="2" strokeLinecap="round" fill="none" />
        </svg>
      );
    case "royal":
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full" aria-hidden="true">
          <rect width="80" height="80" rx="40" fill="#EEF2FF" />
          <path d="M21 50l4-18 10 9 5-14 5 14 10-9 4 18H21z" fill="#4338CA" />
          <rect x="22" y="52" width="36" height="5" rx="2.5" fill="#312E81" />
          <circle cx="40" cy="24" r="3" fill="#F59E0B" />
        </svg>
      );
    case "lotus":
      return (
        <svg viewBox="0 0 80 80" className="w-full h-full" aria-hidden="true">
          <rect width="80" height="80" rx="40" fill="#FDF2F8" />
          <path d="M40 22c6 8 8 16 0 26-8-10-6-18 0-26z" fill="#BE185D" />
          <path d="M26 30c9 3 14 10 14 19-9-1-15-8-14-19z" fill="#EC4899" />
          <path d="M54 30c-9 3-14 10-14 19 9-1 15-8 14-19z" fill="#EC4899" />
          <rect x="24" y="53" width="32" height="4" rx="2" fill="#9D174D" />
        </svg>
      );
    case "initial":
    default:
      return (
        <span className="text-3xl font-extrabold select-none" aria-hidden="true">
          {initial}
        </span>
      );
  }
}
