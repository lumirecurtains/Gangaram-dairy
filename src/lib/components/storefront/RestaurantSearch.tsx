"use client";

import { useState, useEffect, useRef } from "react";
import { Check, RotateCcw, Search, SlidersHorizontal, X } from "lucide-react";

export type DietaryFilter = "all" | "veg" | "non_veg";
export type MenuSortOption = "recommended" | "price_asc" | "price_desc";

interface RestaurantSearchProps {
  value?: string;
  onSearch: (query: string) => void;
  dietaryFilter?: DietaryFilter;
  onChangeDietary?: (filter: DietaryFilter) => void;
  sortBy?: MenuSortOption;
  onChangeSort?: (sort: MenuSortOption) => void;
}

const DIETARY_LABELS: Record<DietaryFilter, string> = {
  all: "All",
  veg: "Pure Veg",
  non_veg: "Non-Veg",
};

const SORT_LABELS: Record<MenuSortOption, string> = {
  recommended: "Recommended",
  price_asc: "Price: Low to High",
  price_desc: "Price: High to Low",
};

export function RestaurantSearch({
  value,
  onSearch,
  dietaryFilter = "all",
  onChangeDietary,
  sortBy = "recommended",
  onChangeSort,
}: RestaurantSearchProps) {
  const [query, setQuery] = useState(value ?? "");
  const [filterOpen, setFilterOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (value !== undefined && value !== query) {
      setQuery(value);
    }
    // Sync external resets (e.g., "Show all dishes" or branch switch) without fighting local typing
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value]);

  useEffect(() => {
    const handler = setTimeout(() => {
      onSearch(query);
    }, 150);
    return () => clearTimeout(handler);
  }, [query, onSearch]);

  useEffect(() => {
    if (!filterOpen || typeof document === "undefined") return;
    const handlePointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setFilterOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setFilterOpen(false);
      }
    };
    document.addEventListener("pointerdown", handlePointerDown);
    document.addEventListener("keydown", handleKeyDown);
    return () => {
      document.removeEventListener("pointerdown", handlePointerDown);
      document.removeEventListener("keydown", handleKeyDown);
    };
  }, [filterOpen]);

  const showFilterButton = Boolean(onChangeDietary || onChangeSort);
  const hasActiveFilter = dietaryFilter !== "all" || sortBy !== "recommended";

  const activeSummaryParts: string[] = [];
  if (dietaryFilter !== "all") activeSummaryParts.push(DIETARY_LABELS[dietaryFilter]);
  if (sortBy !== "recommended") activeSummaryParts.push(SORT_LABELS[sortBy]);

  const handleResetFilters = () => {
    onChangeDietary?.("all");
    onChangeSort?.("recommended");
    setFilterOpen(false);
  };

  return (
    <div ref={containerRef} className="relative w-full space-y-2">
      <div className="flex items-center gap-2.5 w-full">
        <div className="relative flex-1 min-w-0">
          <div className="absolute inset-y-0 left-0 pl-4 flex items-center pointer-events-none">
            <Search
              className="h-[18px] w-[18px] opacity-50"
              style={{ color: "var(--text-secondary)" }}
              aria-hidden="true"
            />
          </div>
          <input
            type="text"
            aria-label="Search the menu"
            placeholder="Search the menu..."
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="block w-full min-h-[48px] pl-11 pr-11 py-3 rounded-full text-sm transition-shadow focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)]"
            style={{
              background: "var(--surface)",
              color: "var(--text)",
              boxShadow: "var(--shadow-sm)",
            }}
          />
          {query && (
            <button
              type="button"
              onClick={() => setQuery("")}
              className="absolute inset-y-0 right-1 inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-full hover:opacity-80"
              aria-label="Clear search"
            >
              <X
                className="h-4 w-4 opacity-60"
                style={{ color: "var(--text)" }}
                aria-hidden="true"
              />
            </button>
          )}
        </div>

        {showFilterButton && (
          <button
            type="button"
            onClick={() => setFilterOpen((prev) => !prev)}
            aria-expanded={filterOpen}
            aria-haspopup="dialog"
            aria-label={
              hasActiveFilter
                ? `Filter and sort menu (${activeSummaryParts.join(", ")})`
                : "Filter and sort menu"
            }
            className={`relative inline-flex items-center justify-center w-12 h-12 min-w-[48px] min-h-[48px] rounded-full flex-shrink-0 transition-transform active:scale-95 shadow-sm ${
              hasActiveFilter
                ? "bg-[#146C32] text-white"
                : "bg-[#181512] dark:bg-[var(--surface)] text-white dark:text-[var(--text)] dark:border dark:border-[var(--border)]"
            }`}
          >
            <SlidersHorizontal className="w-[18px] h-[18px]" aria-hidden="true" />
            {hasActiveFilter && (
              <span
                aria-hidden="true"
                className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-white border-2 border-[#146C32]"
              />
            )}
          </button>
        )}
      </div>

      {/* Active filter summary pill (shown only when a filter/sort is active) */}
      {hasActiveFilter && (
        <div className="flex items-center gap-2 flex-wrap">
          <button
            type="button"
            onClick={handleResetFilters}
            aria-label={`Active filters: ${activeSummaryParts.join(", ")}. Tap to reset`}
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-1.5 rounded-full text-xs font-semibold border transition-colors"
            style={{
              background: "var(--surface)",
              borderColor: "var(--border)",
              color: "var(--text)",
            }}
          >
            <span>{activeSummaryParts.join(" · ")}</span>
            <X className="w-3.5 h-3.5 opacity-70" aria-hidden="true" />
          </button>
        </div>
      )}

      {/* Clean Floating Filter & Sort Popover */}
      {filterOpen && showFilterButton && (
        <div
          role="dialog"
          aria-label="Menu filter and sort options"
          className="absolute right-0 top-[56px] z-40 w-full max-w-[320px] rounded-3xl border p-4 shadow-xl space-y-4"
          style={{
            background: "var(--surface)",
            borderColor: "var(--border)",
            color: "var(--text)",
          }}
        >
          <div className="flex items-center justify-between">
            <p className="text-sm font-bold">Filter &amp; Sort</p>
            <button
              type="button"
              onClick={() => setFilterOpen(false)}
              aria-label="Close filter options"
              className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] -mr-2 rounded-full hover:opacity-75"
              style={{ color: "var(--text-secondary)" }}
            >
              <X className="w-4 h-4" aria-hidden="true" />
            </button>
          </div>

          {onChangeDietary && (
            <div className="space-y-2">
              <p
                className="text-xs font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                Dietary
              </p>
              <div className="grid grid-cols-3 gap-2">
                {(["all", "veg", "non_veg"] as const).map((option) => {
                  const active = dietaryFilter === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        onChangeDietary(option);
                        setFilterOpen(false);
                      }}
                      className={`min-h-[44px] px-2.5 rounded-2xl text-xs font-semibold border transition-colors ${
                        active
                          ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-[#181512] dark:border-[var(--primary-fill)]"
                          : "hover:opacity-85"
                      }`}
                      style={
                        !active
                          ? {
                              background: "var(--bg)",
                              borderColor: "var(--border)",
                              color: "var(--text)",
                            }
                          : undefined
                      }
                    >
                      {DIETARY_LABELS[option]}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {onChangeSort && (
            <div className="space-y-2">
              <p
                className="text-xs font-semibold uppercase tracking-wide"
                style={{ color: "var(--text-secondary)" }}
              >
                Sort by
              </p>
              <div className="space-y-1.5">
                {(["recommended", "price_asc", "price_desc"] as const).map((option) => {
                  const active = sortBy === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        onChangeSort(option);
                        setFilterOpen(false);
                      }}
                      className={`w-full min-h-[44px] px-3.5 rounded-2xl text-xs font-semibold border flex items-center justify-between transition-colors ${
                        active
                          ? "bg-[#181512] dark:bg-[var(--primary-fill)] text-white border-[#181512] dark:border-[var(--primary-fill)]"
                          : "hover:opacity-85"
                      }`}
                      style={
                        !active
                          ? {
                              background: "var(--bg)",
                              borderColor: "var(--border)",
                              color: "var(--text)",
                            }
                          : undefined
                      }
                    >
                      <span>{SORT_LABELS[option]}</span>
                      {active && <Check className="w-3.5 h-3.5" aria-hidden="true" />}
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {hasActiveFilter && (
            <button
              type="button"
              onClick={handleResetFilters}
              className="w-full min-h-[44px] px-3 rounded-2xl border text-xs font-semibold inline-flex items-center justify-center gap-1.5 hover:opacity-85"
              style={{
                background: "var(--bg)",
                borderColor: "var(--border)",
                color: "var(--text)",
              }}
            >
              <RotateCcw className="w-3.5 h-3.5" aria-hidden="true" />
              Reset all filters
            </button>
          )}
        </div>
      )}
    </div>
  );
}
