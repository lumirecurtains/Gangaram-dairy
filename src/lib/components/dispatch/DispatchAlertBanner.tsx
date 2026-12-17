"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { AlertOctagon, ArrowRight } from "lucide-react";
import { useAuth } from "@/lib/contexts";

interface IncidentSummary {
  id: string;
  failureId: string;
  severity?: "WARN" | "CRITICAL";
  description: string;
  status: "open" | "acknowledged" | "resolved";
}

interface DispatchAlertBannerProps {
  merchantId?: string;
  isSuperAdmin?: boolean;
}

export function DispatchAlertBanner({
  merchantId,
  isSuperAdmin = false,
}: DispatchAlertBannerProps) {
  const { user } = useAuth();
  const [openIncidents, setOpenIncidents] = useState<IncidentSummary[]>([]);

  useEffect(() => {
    if (!user) return;
    if (!isSuperAdmin && !merchantId) return;

    let active = true;
    async function load() {
      try {
        const token = await user!.getIdToken();
        const endpoint = isSuperAdmin
          ? "/api/v1/admin/incidents?status=open"
          : `/api/v1/hotel/incidents?merchantId=${encodeURIComponent(merchantId!)}`;
        const res = await fetch(endpoint, {
          headers: { Authorization: `Bearer ${token}` },
        });
        if (!res.ok) return;
        const data = await res.json();
        if (!active) return;
        const list = Array.isArray(data.incidents) ? (data.incidents as IncidentSummary[]) : [];
        setOpenIncidents(list.filter((i) => i.status === "open"));
      } catch {
        // Non-blocking observability banner
      }
    }
    load();
    return () => {
      active = false;
    };
  }, [user, merchantId, isSuperAdmin]);

  if (openIncidents.length === 0) {
    return null;
  }

  const hasCritical = openIncidents.some((i) => i.severity === "CRITICAL");
  const latest = openIncidents[0];

  return (
    <div
      className={`mb-6 p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
        hasCritical
          ? "bg-red-50 border-red-300 text-red-900"
          : "bg-amber-50 border-amber-300 text-amber-900"
      }`}
    >
      <div className="flex items-start gap-3">
        <AlertOctagon className="w-5 h-5 mt-0.5 flex-shrink-0" />
        <div>
          <p className="font-bold text-sm">
            {openIncidents.length} Open Operational Alert{openIncidents.length > 1 ? "s" : ""}{" "}
            {hasCritical ? "(CRITICAL)" : ""}
          </p>
          <p className="text-xs mt-0.5 opacity-90">{latest.description}</p>
        </div>
      </div>

      <Link
        href={isSuperAdmin ? "/admin/incidents" : "/hotel/orders"}
        className="inline-flex items-center gap-1.5 text-xs font-bold underline whitespace-nowrap"
      >
        {isSuperAdmin ? "Open Incident Manager" : "Inspect Active Orders"}
        <ArrowRight className="w-3.5 h-3.5" />
      </Link>
    </div>
  );
}
