"use client";

import { useState, useEffect } from "react";
import { Search, SlidersHorizontal, X } from "lucide-react";

interface RestaurantSearchProps {
  value?: string;
  onSearch: (query: string) => void;
  vegOnly?: boolean;
  onToggleVegOnly?: () => void;
}

export function RestaurantSearch({
  value,
  onSearch,
  vegOnly = false,
  onToggleVegOnly,
}: RestaurantSearchProps) {
  const [query, setQuery] = useState(value ?? "");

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

  return (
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

      {onToggleVegOnly && (
        <button
          type="button"
          onClick={onToggleVegOnly}
          aria-pressed={vegOnly}
          aria-label={vegOnly ? "Showing vegetarian dishes only. Tap to show all" : "Filter vegetarian dishes only"}
          className={`relative inline-flex items-center justify-center w-12 h-12 min-w-[48px] min-h-[48px] rounded-full flex-shrink-0 transition-transform active:scale-95 shadow-sm ${
            vegOnly
              ? "bg-[#146C32] text-white"
              : "bg-[#181512] dark:bg-[var(--surface)] text-white dark:text-[var(--text)] dark:border dark:border-[var(--border)]"
          }`}
        >
          <SlidersHorizontal className="w-[18px] h-[18px]" aria-hidden="true" />
          {vegOnly && (
            <span
              aria-hidden="true"
              className="absolute -top-0.5 -right-0.5 w-3 h-3 rounded-full bg-white border-2 border-[#146C32]"
            />
          )}
        </button>
      )}
    </div>
  );
}
