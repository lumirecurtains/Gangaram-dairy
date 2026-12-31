"use client";

import { usePathname, useRouter } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { popSmartBackTarget } from "@/lib/navigation/navStack";

interface SmartBackButtonProps {
  fallbackHref: string;
  ariaLabel?: string;
  "aria-label"?: string;
  label?: string;
  className?: string;
}

export function SmartBackButton({
  fallbackHref,
  ariaLabel,
  "aria-label": ariaLabelProp,
  label,
  className = "inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 active:scale-[0.98] transition-opacity",
}: SmartBackButtonProps) {
  const router = useRouter();
  const pathname = usePathname() || "/";
  const resolvedAriaLabel = ariaLabelProp ?? ariaLabel ?? "Back";

  const handleBack = () => {
    const target = popSmartBackTarget(pathname, fallbackHref);
    router.push(target);
  };

  return (
    <button
      type="button"
      onClick={handleBack}
      aria-label={resolvedAriaLabel}
      className={className}
      style={{ color: "var(--text-secondary)" }}
    >
      <ArrowLeft className={label ? "w-4 h-4" : "w-5 h-5"} aria-hidden="true" />
      {label ? <span>{label}</span> : null}
    </button>
  );
}
