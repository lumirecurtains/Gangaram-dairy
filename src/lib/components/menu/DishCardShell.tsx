"use client";

import type { ReactNode } from "react";
import { IndianRupee } from "lucide-react";
import {
  SafeFoodImage,
  hasRenderableFoodImage,
} from "@/lib/components/common/SafeFoodImage";

export type DishCardVariant = "vertical" | "compact" | "minimal";

export function VegIndicator({ veg = true }: { veg?: boolean }) {
  return (
    <span
      className="w-4 h-4 rounded-sm border-2 flex items-center justify-center flex-shrink-0"
      style={{ borderColor: veg ? "var(--accent)" : "var(--error)" }}
      role="img"
      aria-label={veg ? "Vegetarian" : "Non-vegetarian"}
    >
      <span
        className="w-2 h-2 rounded-full"
        style={{ background: veg ? "var(--accent)" : "var(--error)" }}
        aria-hidden="true"
      />
    </span>
  );
}

export interface DishCardShellProps {
  id?: string;
  name: string;
  description?: string;
  ourPrice: number;
  aggregatorPrice?: number | null;
  imageUrl?: string | null;
  veg?: boolean;
  isAvailable?: boolean;
  isHighlighted?: boolean;
  badgeLabel?: string | null;
  metaLabel?: string | null;
  inCartQtyLabel?: string | null;
  onInspect?: () => void;
  variant?: DishCardVariant;
  priority?: boolean;
  imageSizes?: string;
  actionSlot?: ReactNode;
}

export function DishCardShell({
  id,
  name,
  description,
  ourPrice,
  aggregatorPrice = null,
  imageUrl,
  veg = true,
  isAvailable = true,
  isHighlighted = false,
  badgeLabel = null,
  metaLabel = null,
  inCartQtyLabel = null,
  onInspect,
  variant = "vertical",
  priority = false,
  imageSizes,
  actionSlot,
}: DishCardShellProps) {
  const savings =
    typeof aggregatorPrice === "number" && aggregatorPrice > ourPrice
      ? aggregatorPrice - ourPrice
      : 0;
  const fallbackVariant = veg ? "veg" : "non_veg";

  const highlightClasses = isHighlighted
    ? "ring-2 ring-[var(--primary)] ring-offset-2 scale-[1.01] shadow-glow z-10"
    : "";

  const baseClasses = `relative overflow-hidden rounded-2xl transition-[transform,box-shadow] duration-200 ease-out ${
    !isAvailable ? "opacity-75" : "hover:-translate-y-0.5 hover:shadow-md"
  } ${highlightClasses}`;

  const vegBadge = <VegIndicator veg={veg} />;

  const priceBlock = (
    <div className="flex items-center gap-1.5 flex-wrap min-w-0">
      <span
        className="inline-flex items-center font-bold text-sm sm:text-base tabular-nums"
        aria-label={`₹${ourPrice}`}
      >
        <IndianRupee className="w-3.5 h-3.5" aria-hidden="true" />
        {ourPrice}
      </span>
      {savings > 0 && aggregatorPrice !== null && (
        <>
          <span
            className="inline-flex items-center text-[11px] sm:text-xs line-through tabular-nums"
            style={{ color: "var(--text-secondary)" }}
            aria-hidden="true"
          >
            <IndianRupee className="w-3 h-3" />
            {aggregatorPrice}
          </span>
          <span
            className="text-[11px] font-semibold px-1.5 sm:px-2 py-0.5 rounded-full tabular-nums whitespace-nowrap"
            style={{ background: "var(--accent-light)", color: "var(--accent)" }}
          >
            Save ₹{savings}
          </span>
        </>
      )}
    </div>
  );

  if (variant === "minimal") {
    const hasPhoto = hasRenderableFoodImage(imageUrl);
    const cardInner = (
      <>
        {/* Clean White Photo Stage — floating studio dish directly on white card (video_1.mp4 00:00) */}
        <div className="relative aspect-[4/3] w-full flex items-center justify-center px-3 pt-3 pb-1 sm:px-4 sm:pt-4 overflow-hidden">
          <div className="relative w-full h-full rounded-2xl overflow-hidden flex items-center justify-center">
            <SafeFoodImage
              src={imageUrl}
              alt={name}
              sizes={
                imageSizes ??
                "(max-width: 640px) 46vw, (max-width: 1024px) 32vw, 24vw"
              }
              priority={priority}
              fallbackVariant={fallbackVariant}
              className={
                hasPhoto
                  ? "object-contain p-1 drop-shadow-[0_10px_18px_rgba(24,21,18,0.14)]"
                  : "object-cover rounded-2xl"
              }
            />
          </div>
          {!isAvailable && (
            <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/40">
              <span className="px-2.5 py-1 rounded-full text-[11px] font-bold text-white bg-[#181512]/85">
                Sold Out
              </span>
            </div>
          )}
        </div>

        {/* Crisp Title + Quiet Subtitle + Price Row (Zero + / - buttons, zero divider) */}
        <div className="px-3.5 pb-3.5 pt-0.5 sm:px-4 sm:pb-4 flex-1 flex flex-col justify-between gap-2 text-left">
          <div className="min-w-0">
            <h3
              className="font-semibold text-[15px] leading-snug line-clamp-1"
              style={{ color: "var(--text)" }}
            >
              {name}
            </h3>
            <div className="flex items-center gap-1.5 mt-1 min-w-0">
              <VegIndicator veg={veg} />
              <span
                className="text-xs truncate"
                style={{ color: "var(--text-secondary)" }}
              >
                {metaLabel || (veg ? "Pure Veg" : "Fresh Kitchen")}
              </span>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 pt-0.5">
            <span
              className="inline-flex items-center font-bold text-[15px] tabular-nums"
              style={{ color: "var(--text)" }}
              aria-label={`₹${ourPrice}`}
            >
              ₹{ourPrice}
            </span>

            {inCartQtyLabel ? (
              <span
                className="inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
                aria-label={`${inCartQtyLabel} in bag`}
              >
                {inCartQtyLabel}
              </span>
            ) : (
              <span
                className="w-2.5 h-2.5 rounded-full opacity-20"
                style={{ background: "var(--text-secondary)" }}
                aria-hidden="true"
              />
            )}
          </div>
        </div>
      </>
    );

    return (
      <article
        id={id}
        className={`relative rounded-[24px] overflow-hidden transition-[transform,box-shadow] duration-200 ease-out ${
          !isAvailable ? "opacity-70" : "hover:-translate-y-0.5 hover:shadow-md"
        } ${highlightClasses}`}
        style={{
          background: "var(--surface)",
          boxShadow: "var(--shadow-sm)",
        }}
        aria-label={`${name}, ₹${ourPrice}${!isAvailable ? ", currently unavailable" : ""}`}
      >
        {onInspect ? (
          <button
            type="button"
            onClick={onInspect}
            aria-label={`Explore ${name}, ₹${ourPrice}${!isAvailable ? ", currently unavailable" : ""}`}
            className="flex flex-col w-full h-full min-h-[44px] text-left rounded-[24px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 active:scale-[0.985] transition-transform"
          >
            {cardInner}
          </button>
        ) : (
          <div className="flex flex-col w-full h-full">{cardInner}</div>
        )}
      </article>
    );
  }

  if (variant === "compact") {
    const compactMedia = (
      <div
        className="relative w-24 h-24 rounded-xl flex-shrink-0 overflow-hidden"
        style={{ background: "var(--surface-muted)" }}
      >
        <SafeFoodImage
          src={imageUrl}
          alt={name}
          sizes={imageSizes ?? "96px"}
          priority={priority}
          fallbackVariant={fallbackVariant}
          className="object-cover"
        />
        {!isAvailable && (
          <div className="absolute inset-0 flex items-center justify-center bg-black/50">
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold text-white bg-black/75">
              Sold Out
            </span>
          </div>
        )}
      </div>
    );

    const compactHeading = (
      <div className="flex items-center gap-2">
        {vegBadge}
        <h3 className="font-semibold text-sm sm:text-base truncate">{name}</h3>
      </div>
    );

    return (
      <article
        id={id}
        className={`${baseClasses} flex gap-3.5 p-3.5`}
        style={{
          background: "var(--surface)",
          border: `1px solid ${isHighlighted ? "var(--primary)" : "var(--border)"}`,
        }}
        aria-label={`${name}, ₹${ourPrice}${!isAvailable ? ", currently unavailable" : ""}`}
      >
        {!isAvailable && (
          <div className="absolute inset-0 z-10 sold-out-stripes rounded-2xl pointer-events-none" />
        )}

        {onInspect ? (
          <button
            type="button"
            onClick={onInspect}
            aria-label={`Explore ${name}`}
            className="flex-shrink-0 rounded-xl text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
          >
            {compactMedia}
          </button>
        ) : (
          compactMedia
        )}

        <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
          <div>
            {badgeLabel && (
              <span
                className="inline-block mb-1 px-2 py-0.5 rounded-full text-[11px] font-bold"
                style={{ background: "var(--warning-light)", color: "var(--warning)" }}
              >
                {badgeLabel}
              </span>
            )}
            {onInspect ? (
              <button
                type="button"
                onClick={onInspect}
                className="block w-full text-left rounded-lg hover:opacity-85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
              >
                {compactHeading}
              </button>
            ) : (
              compactHeading
            )}
            {metaLabel && (
              <p className="text-xs mt-0.5 truncate" style={{ color: "var(--text-secondary)" }}>
                {metaLabel}
              </p>
            )}
            {description && (
              <p
                className="text-xs sm:text-sm line-clamp-2 mt-1"
                style={{ color: "var(--text-secondary)" }}
              >
                {description}
              </p>
            )}
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            {priceBlock}
            <div className="relative z-20 flex-shrink-0">{actionSlot}</div>
          </div>
        </div>
      </article>
    );
  }

  const verticalMediaAndTitle = (
    <>
      {/* 16:10 Media */}
      <div
        className="relative aspect-[16/10] w-full overflow-hidden"
        style={{ background: "var(--surface-muted)" }}
      >
        <SafeFoodImage
          src={imageUrl}
          alt={name}
          sizes={
            imageSizes ??
            "(max-width: 640px) 50vw, (max-width: 1024px) 50vw, (max-width: 1536px) 33vw, 25vw"
          }
          priority={priority}
          fallbackVariant={fallbackVariant}
          className="object-cover"
        />
        {badgeLabel && (
          <span
            className="absolute top-2 left-2 sm:top-2.5 sm:left-2.5 z-10 px-2.5 py-0.5 rounded-full text-[11px] font-bold shadow-sm"
            style={{ background: "var(--surface)", color: "var(--warning)", border: "1px solid var(--border)" }}
          >
            {badgeLabel}
          </span>
        )}
        {!isAvailable && (
          <div className="absolute inset-0 z-10 flex items-center justify-center bg-black/45">
            <span className="px-3 py-1 rounded-full text-xs font-bold text-white bg-black/75">
              Sold Out
            </span>
          </div>
        )}
      </div>

      {/* Title inside inspect trigger */}
      <div className="px-3 pt-3 sm:px-4 sm:pt-4">
        <div className="flex items-start gap-1.5 sm:gap-2 mb-1">
          <div className="mt-0.5">{vegBadge}</div>
          <h3 className="font-bold text-sm sm:text-base leading-snug line-clamp-2">{name}</h3>
        </div>
      </div>
    </>
  );

  return (
    <article
      id={id}
      className={`${baseClasses} flex flex-col h-full`}
      style={{
        background: "var(--surface)",
        border: `1px solid ${isHighlighted ? "var(--primary)" : "var(--border)"}`,
      }}
      aria-label={`${name}, ₹${ourPrice}${!isAvailable ? ", currently unavailable" : ""}`}
    >
      {!isAvailable && (
        <div className="absolute inset-0 z-10 sold-out-stripes rounded-2xl pointer-events-none" />
      )}

      {onInspect ? (
        <button
          type="button"
          onClick={onInspect}
          aria-label={`Explore ${name}`}
          className="block w-full text-left rounded-t-2xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
        >
          {verticalMediaAndTitle}
        </button>
      ) : (
        verticalMediaAndTitle
      )}

      {/* Body (sibling to inspect button — zero nested buttons) */}
      <div className="px-3 pb-3 sm:px-4 sm:pb-4 flex-1 flex flex-col">
        {metaLabel && (
          <p className="text-xs mb-1 truncate" style={{ color: "var(--text-secondary)" }}>
            {metaLabel}
          </p>
        )}

        {description && (
          <p
            className="text-xs sm:text-sm leading-relaxed line-clamp-2 mb-2.5 sm:mb-3"
            style={{ color: "var(--text-secondary)" }}
          >
            {description}
          </p>
        )}

        <div
          className="mt-auto pt-2.5 sm:pt-3 border-t flex items-center justify-between gap-2 flex-wrap"
          style={{ borderColor: "var(--border)" }}
        >
          {priceBlock}
          <div className="relative z-20 flex-shrink-0">{actionSlot}</div>
        </div>
      </div>
    </article>
  );
}
