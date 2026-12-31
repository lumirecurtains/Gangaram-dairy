"use client";

import {
  Coffee,
  Cookie,
  Flame,
  LayoutGrid,
  Sparkles,
  UtensilsCrossed,
} from "lucide-react";
import { SafeFoodImage } from "@/lib/components/common/SafeFoodImage";

interface CategoryTabsProps {
  categories: string[];
  selected: string | null;
  onSelect: (val: string | null) => void;
  categoryPreviews?: Record<string, string>;
}

function getCategoryIcon(category: string) {
  const lower = category.toLowerCase();
  if (/sweet|mithai|dessert|halwa|ladoo|barfi/.test(lower)) {
    return <Sparkles className="w-5 h-5" aria-hidden="true" />;
  }
  if (/drink|bever|lassi|shake|chai|coffee|tea|juice|dairy|milk/.test(lower)) {
    return <Coffee className="w-5 h-5" aria-hidden="true" />;
  }
  if (/snack|chaat|starter|samosa|pakora|roll|wrap|fast/.test(lower)) {
    return <Cookie className="w-5 h-5" aria-hidden="true" />;
  }
  if (/grill|tandoor|biryani|spicy|tikka|curry|main|thali|bread/.test(lower)) {
    return <Flame className="w-5 h-5" aria-hidden="true" />;
  }
  return <UtensilsCrossed className="w-5 h-5" aria-hidden="true" />;
}

export function CategoryTabs({
  categories,
  selected,
  onSelect,
  categoryPreviews,
}: CategoryTabsProps) {
  return (
    <div
      role="tablist"
      aria-label="Menu categories"
      className="flex items-start gap-3.5 overflow-x-auto py-1.5 px-1 scrollbar-none"
    >
      {/* "All" solid obsidian rounded-square tile — exact video_1.mp4 00:00 */}
      <button
        type="button"
        role="tab"
        aria-selected={selected === null}
        onClick={() => onSelect(null)}
        className="flex flex-col items-center gap-1.5 flex-shrink-0 min-w-[56px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] rounded-2xl transition-transform active:scale-95"
      >
        <span
          className={`w-14 h-14 rounded-2xl flex items-center justify-center transition-colors shadow-xs ${
            selected === null
              ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white"
              : "border"
          }`}
          style={
            selected !== null
              ? {
                  background: "var(--surface)",
                  borderColor: "var(--border)",
                  color: "var(--text)",
                }
              : undefined
          }
        >
          <LayoutGrid className="w-5 h-5" aria-hidden="true" />
        </span>
        <span
          className={`text-xs leading-tight whitespace-nowrap ${
            selected === null ? "font-bold" : "font-medium"
          }`}
          style={{
            color: selected === null ? "var(--text)" : "var(--text-secondary)",
          }}
        >
          All
        </span>
        <span
          aria-hidden="true"
          className={`h-0.5 w-6 rounded-full transition-opacity ${
            selected === null ? "opacity-100 bg-[#181512] dark:bg-[var(--primary)]" : "opacity-0"
          }`}
        />
      </button>

      {/* Dynamic live categories — zero hardcoded list */}
      {categories.map((cat) => {
        const isActive = selected === cat;
        const previewUrl = categoryPreviews?.[cat] || null;
        return (
          <button
            key={cat}
            type="button"
            role="tab"
            aria-selected={isActive}
            onClick={() => onSelect(isActive ? null : cat)}
            className="flex flex-col items-center gap-1.5 flex-shrink-0 min-w-[56px] max-w-[76px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] rounded-2xl transition-transform active:scale-95"
          >
            <span
              className={`relative w-14 h-14 rounded-2xl overflow-hidden flex items-center justify-center transition-all ${
                isActive
                  ? "ring-2 ring-[#181512] dark:ring-[var(--primary)] ring-offset-2 ring-offset-[var(--bg)]"
                  : ""
              }`}
              style={{
                background: isActive ? "var(--surface)" : "var(--surface-muted)",
                color: isActive ? "var(--text)" : "var(--text-secondary)",
              }}
            >
              {previewUrl ? (
                <SafeFoodImage
                  src={previewUrl}
                  alt={cat}
                  sizes="56px"
                  className="object-contain p-1.5"
                />
              ) : (
                getCategoryIcon(cat)
              )}
            </span>
            <span
              className={`text-xs leading-tight text-center truncate w-full capitalize ${
                isActive ? "font-bold" : "font-medium"
              }`}
              style={{
                color: isActive ? "var(--text)" : "var(--text-secondary)",
              }}
            >
              {cat}
            </span>
            <span
              aria-hidden="true"
              className={`h-0.5 w-6 rounded-full transition-opacity ${
                isActive ? "opacity-100 bg-[#181512] dark:bg-[var(--primary)]" : "opacity-0"
              }`}
            />
          </button>
        );
      })}
    </div>
  );
}
