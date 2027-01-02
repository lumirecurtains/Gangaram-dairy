"use client";

interface SkeletonProps {
  className?: string;
}

export function Skeleton({ className = "" }: SkeletonProps) {
  return <div className={`skeleton ${className}`} />;
}

export function RestaurantCardSkeleton() {
  return (
    <div className="rounded-xl p-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
      <Skeleton className="w-full h-40 rounded-lg mb-3" />
      <Skeleton className="w-3/4 h-5 rounded mb-2" />
      <Skeleton className="w-1/2 h-4 rounded mb-2" />
      <Skeleton className="w-1/3 h-4 rounded" />
    </div>
  );
}

export interface MenuItemSkeletonProps {
  variant?: "compact" | "vertical" | "minimal";
}

export function MenuItemSkeleton({ variant = "compact" }: MenuItemSkeletonProps) {
  if (variant === "minimal") {
    return (
      <div
        className="rounded-[24px] overflow-hidden flex flex-col h-full"
        style={{ background: "var(--surface)", boxShadow: "var(--shadow-sm)" }}
        aria-hidden="true"
      >
        <div className="aspect-[4/3] w-full px-3 pt-3 pb-1 sm:px-4 sm:pt-4">
          <Skeleton className="w-full h-full rounded-2xl" />
        </div>
        <div className="px-3.5 pb-3.5 pt-0.5 sm:px-4 sm:pb-4 flex-1 flex flex-col justify-between gap-2">
          <div className="space-y-1.5">
            <Skeleton className="w-3/4 h-4 rounded" />
            <Skeleton className="w-1/2 h-3 rounded" />
          </div>
          <div className="flex items-center justify-between pt-0.5">
            <Skeleton className="w-12 h-4 rounded" />
            <Skeleton className="w-2.5 h-2.5 rounded-full" />
          </div>
        </div>
      </div>
    );
  }

  if (variant === "vertical") {
    return (
      <div
        className="rounded-2xl overflow-hidden flex flex-col h-full"
        style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        aria-hidden="true"
      >
        <Skeleton className="aspect-[16/10] w-full rounded-none" />
        <div className="p-4 flex-1 flex flex-col">
          <Skeleton className="w-3/4 h-5 rounded mb-2" />
          <Skeleton className="w-full h-4 rounded mb-1.5" />
          <Skeleton className="w-2/3 h-4 rounded mb-4" />
          <div
            className="mt-auto pt-3 border-t flex items-center justify-between gap-2"
            style={{ borderColor: "var(--border)" }}
          >
            <Skeleton className="w-16 h-6 rounded" />
            <Skeleton className="w-20 h-11 rounded-xl" />
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex gap-3 p-4 rounded-lg" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
      <Skeleton className="w-20 h-20 rounded-lg flex-shrink-0" />
      <div className="flex-1 space-y-2">
        <Skeleton className="w-2/3 h-5 rounded" />
        <Skeleton className="w-full h-4 rounded" />
        <Skeleton className="w-1/4 h-4 rounded" />
      </div>
    </div>
  );
}
