"use client";

import { useState, type ReactNode } from "react";
import { IndianRupee, Info } from "lucide-react";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";

export type DishCardVariant = "vertical" | "compact";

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
  freshBatchLabel?: string | null;
  purityNote?: string | null;
  onInspect?: () => void;
  variant?: DishCardVariant;
  priority?: boolean;
  imageSizes?: string;
  actionSlot: ReactNode;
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
  freshBatchLabel = null,
  purityNote = null,
  onInspect,
  variant = "vertical",
  priority = false,
  imageSizes,
  actionSlot,
}: DishCardShellProps) {
  const [purityExpanded, setPurityExpanded] = useState(false);

  const savings =
    typeof aggregatorPrice === "number" && aggregatorPrice > ourPrice
      ? aggregatorPrice - ourPrice
      : 0;
  const fallbackVariant = veg ? "veg" : "non_veg";
  const trimmedPurityNote =
    typeof purityNote === "string" && purityNote.trim().length > 0
      ? purityNote.trim()
      : null;

  const highlightClasses = isHighlighted
    ? "ring-2 ring-[var(--primary)] ring-offset-2 scale-[1.01] shadow-glow z-10"
    : "";

  const baseClasses = `relative overflow-hidden rounded-2xl transition-[transform,box-shadow] duration-200 ease-out ${
    !isAvailable ? "opacity-75" : "hover:-translate-y-0.5 hover:shadow-md"
  } ${highlightClasses}`;

  const vegBadge = <VegIndicator veg={veg} />;

  // Anti-clutter: at most ONE badge per card (freshBatchLabel takes precedence over badgeLabel)
  const activeBadgeLabel = freshBatchLabel || badgeLabel || null;
  const activeBadgeIsFresh = Boolean(freshBatchLabel);

  const purityButton = trimmedPurityNote ? (
    <button
      type="button"
      onClick={() => setPurityExpanded((prev) => !prev)}
      aria-expanded={purityExpanded}
      aria-label={`Purity note for ${name}`}
      className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] w-11 h-11 rounded-xl border transition-opacity hover:opacity-85 flex-shrink-0"
      style={{
        background: purityExpanded ? "var(--brass-rail)" : "var(--bg)",
        borderColor: "var(--brass-border)",
        color: "var(--brass-text)",
      }}
    >
      <Info className="w-4 h-4" aria-hidden="true" />
    </button>
  ) : null;

  const purityPanel =
    trimmedPurityNote && purityExpanded ? (
      <p
        className="mt-2 rounded-xl border px-3 py-2 text-xs leading-relaxed"
        style={{
          background: "var(--bg)",
          borderColor: "var(--brass-border)",
          color: "var(--brass-text)",
        }}
      >
        {trimmedPurityNote}
      </p>
    ) : null;

  const priceBlock = (
    <div className="flex items-center gap-2 flex-wrap">
      <span
        className="inline-flex items-center font-bold text-base tabular-nums"
        aria-label={`₹${ourPrice}`}
      >
        <IndianRupee className="w-3.5 h-3.5" aria-hidden="true" />
        {ourPrice}
      </span>
      {savings > 0 && aggregatorPrice !== null && (
        <>
          <span
            className="inline-flex items-center text-xs line-through tabular-nums"
            style={{ color: "var(--text-secondary)" }}
            aria-hidden="true"
          >
            <IndianRupee className="w-3 h-3" />
            {aggregatorPrice}
          </span>
          <span
            className="text-xs font-semibold px-2 py-0.5 rounded-full tabular-nums"
            style={{ background: "var(--accent-light)", color: "var(--accent)" }}
          >
            Save ₹{savings}
          </span>
        </>
      )}
    </div>
  );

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
            className="flex-shrink-0 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2 text-left"
          >
            {compactMedia}
          </button>
        ) : (
          compactMedia
        )}

        <div className="flex-1 min-w-0 flex flex-col justify-between gap-2">
          <div>
            {activeBadgeLabel && (
              <div className="flex items-center gap-1.5 flex-wrap mb-1">
                <span
                  className="inline-block px-2 py-0.5 rounded-full text-[11px] font-bold"
                  style={
                    activeBadgeIsFresh
                      ? { background: "var(--primary-light)", color: "var(--primary)" }
                      : { background: "var(--warning-light)", color: "var(--warning)" }
                  }
                >
                  {activeBadgeLabel}
                </span>
              </div>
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
            {purityPanel}
          </div>

          <div className="flex items-center justify-between gap-2 flex-wrap">
            {priceBlock}
            <div className="relative z-20 flex items-center gap-1.5 flex-shrink-0">
              {purityButton}
              {actionSlot}
            </div>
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
            "(max-width: 640px) 100vw, (max-width: 1024px) 50vw, (max-width: 1536px) 33vw, 25vw"
          }
          priority={priority}
          fallbackVariant={fallbackVariant}
          className="object-cover"
        />
        {activeBadgeLabel && (
          <span
            className="absolute top-2.5 left-2.5 z-10 px-2.5 py-1 rounded-full text-xs font-bold shadow-sm"
            style={
              activeBadgeIsFresh
                ? { background: "var(--primary-light)", color: "var(--primary)", border: "1px solid var(--border)" }
                : { background: "var(--surface)", color: "var(--warning)", border: "1px solid var(--border)" }
            }
          >
            {activeBadgeLabel}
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

      {/* Heading inside inspect trigger */}
      <div className="px-4 pt-4">
        <div className="flex items-start gap-2 mb-1.5">
          <div className="mt-0.5">{vegBadge}</div>
          <h3 className="font-bold text-base leading-snug line-clamp-2">{name}</h3>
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
      <div className="px-4 pb-4 flex-1 flex flex-col">
        {metaLabel && (
          <p className="text-xs mb-1.5" style={{ color: "var(--text-secondary)" }}>
            {metaLabel}
          </p>
        )}

        {description && (
          <p
            className="text-sm leading-relaxed line-clamp-2 mb-3"
            style={{ color: "var(--text-secondary)" }}
          >
            {description}
          </p>
        )}

        {purityPanel}

        <div
          className="mt-auto pt-3 border-t flex items-center justify-between gap-2 flex-wrap"
          style={{ borderColor: "var(--border)" }}
        >
          {priceBlock}
          <div className="relative z-20 flex items-center gap-1.5 flex-shrink-0">
            {purityButton}
            {actionSlot}
          </div>
        </div>
      </div>
    </article>
  );
}
