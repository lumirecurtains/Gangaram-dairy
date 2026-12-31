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
  imageSrc?: string;
}

export const PROFILE_AVATAR_PRESETS: readonly ProfileAvatarPreset[] = [
  { id: "initial", label: "Classic Initial", bgLight: "#F6EFE6", accent: "#BC340E" },
  {
    id: "chef",
    label: "Halwai Chef",
    bgLight: "#FFF1E6",
    accent: "#BC340E",
    imageSrc: "/studio/avatars/chef.png",
  },
  {
    id: "sweet",
    label: "Laddoo Mascot",
    bgLight: "#FEF3C7",
    accent: "#9A4407",
    imageSrc: "/studio/avatars/sweet.png",
  },
  {
    id: "chai",
    label: "Kulhad Chai",
    bgLight: "#ECFDF5",
    accent: "#146C32",
    imageSrc: "/studio/avatars/chai.png",
  },
  {
    id: "royal",
    label: "Royal Foodie",
    bgLight: "#EEF2FF",
    accent: "#3730A3",
    imageSrc: "/studio/avatars/royal.png",
  },
  {
    id: "lotus",
    label: "Graceful Chef",
    bgLight: "#FDF2F8",
    accent: "#9D174D",
    imageSrc: "/studio/avatars/lotus.png",
  },
] as const;

export const PROFILE_AVATAR_CHANGE_EVENT = "gangaram-profile-avatar-change";

const AVATAR_STORAGE_PREFIX = "gangaram_profile_avatar_";
const VALID_AVATAR_IDS = new Set<string>(PROFILE_AVATAR_PRESETS.map((p) => p.id));

export function isValidProfileAvatarId(value: unknown): value is ProfileAvatarId {
  return typeof value === "string" && VALID_AVATAR_IDS.has(value);
}

export function getProfileAvatarImageSrc(avatarId: ProfileAvatarId): string | null {
  const preset = PROFILE_AVATAR_PRESETS.find((p) => p.id === avatarId);
  return preset?.imageSrc ?? null;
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
  try {
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(PROFILE_AVATAR_CHANGE_EVENT));
    }
  } catch {
    // Ignore dispatch errors
  }
}

export function ProfileAvatarArtwork({
  avatarId,
  initial,
}: {
  avatarId: ProfileAvatarId;
  initial: string;
}) {
  const imageSrc = getProfileAvatarImageSrc(avatarId);
  if (imageSrc) {
    return (
      // eslint-disable-next-line @next/next/no-img-element
      <img
        src={imageSrc}
        alt=""
        className="w-full h-full object-cover rounded-full"
      />
    );
  }

  return (
    <span className="text-2xl font-extrabold select-none" aria-hidden="true">
      {initial}
    </span>
  );
}
