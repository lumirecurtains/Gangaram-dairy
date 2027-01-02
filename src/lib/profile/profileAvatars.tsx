import React from "react";
import Image from "next/image";
import { useNetworkDelivery } from "@/lib/hooks/useNetworkDelivery";

export type ProfileAvatarId =
  | "initial"
  | "boy-joy"
  | "boy-cool"
  | "boy-heart"
  | "girl-blush"
  | "girl-wink"
  | "girl-star";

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
    id: "boy-joy",
    label: "Happy Foodie (Boy)",
    bgLight: "#FFF1E6",
    accent: "#BC340E",
    imageSrc: "/studio/avatars/boy-joy.png",
  },
  {
    id: "boy-cool",
    label: "Cool Vibes (Boy)",
    bgLight: "#EEF2FF",
    accent: "#3730A3",
    imageSrc: "/studio/avatars/boy-cool.png",
  },
  {
    id: "boy-heart",
    label: "Craving Mode (Boy)",
    bgLight: "#FEF3C7",
    accent: "#9A4407",
    imageSrc: "/studio/avatars/boy-heart.png",
  },
  {
    id: "girl-blush",
    label: "Warm Smile (Girl)",
    bgLight: "#FDF2F8",
    accent: "#9D174D",
    imageSrc: "/studio/avatars/girl-blush.png",
  },
  {
    id: "girl-wink",
    label: "Playful Wink (Girl)",
    bgLight: "#ECFDF5",
    accent: "#146C32",
    imageSrc: "/studio/avatars/girl-wink.png",
  },
  {
    id: "girl-star",
    label: "Starry Yum (Girl)",
    bgLight: "#F5F3FF",
    accent: "#5B21B6",
    imageSrc: "/studio/avatars/girl-star.png",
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
  sizes = "80px",
  priority = false,
}: {
  avatarId: ProfileAvatarId;
  initial: string;
  sizes?: string;
  priority?: boolean;
}) {
  const { imageQuality } = useNetworkDelivery();
  const imageSrc = getProfileAvatarImageSrc(avatarId);
  if (imageSrc) {
    return (
      <Image
        src={imageSrc}
        alt=""
        width={256}
        height={256}
        sizes={sizes}
        quality={imageQuality}
        priority={priority}
        loading={priority ? "eager" : "lazy"}
        decoding="async"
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
