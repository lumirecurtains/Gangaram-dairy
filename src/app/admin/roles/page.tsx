"use client";

import { useState } from "react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { AlertCircle, Check, Loader2, Shield } from "lucide-react";
import { showToast } from "@/lib/components/common/Toast";
import { useAuth } from "@/lib/contexts";

export default function AdminRolesPage() {
  const { user } = useAuth();
  const [targetUid, setTargetUid] = useState("");
  const [merchantId, setMerchantId] = useState("");
  const [loading, setLoading] = useState(false);
  const [apiError, setApiError] = useState<string | null>(null);
  const [roleResult, setRoleResult] = useState<Record<string, unknown> | null>(null);

  const handleAction = async (
    action: string,
    options?: { role?: string; requiresMerchantId?: boolean }
  ) => {
    const trimmedUid = targetUid.trim();
    const trimmedMerchantId = merchantId.trim();

    if (!trimmedUid) {
      const msg = "Please enter a target User UID.";
      setApiError(msg);
      showToast(msg, "error");
      return;
    }

    if (options?.requiresMerchantId && !trimmedMerchantId) {
      const msg = "Branch ID (merchantId) is required for Hotel Admin, Kitchen Staff, and Rider roles.";
      setApiError(msg);
      showToast(msg, "error");
      return;
    }

    setLoading(true);
    setApiError(null);
    setRoleResult(null);

    try {
      const token = await user?.getIdToken();
      const payload: Record<string, unknown> = {
        targetUid: trimmedUid,
        action,
      };
      if (options?.role) payload.role = options.role;
      if (options?.requiresMerchantId) payload.merchantId = trimmedMerchantId;

      const res = await fetch("/api/v1/admin/roles", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify(payload),
      });

      const data = (await res.json()) as Record<string, unknown>;
      if (!res.ok) {
        throw new Error(typeof data.error === "string" ? data.error : "Action failed");
      }

      showToast(`Successfully executed ${action}`, "success");
      setRoleResult(data);
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : "Action failed";
      setApiError(message);
      showToast(message, "error");
    } finally {
      setLoading(false);
    }
  };

  return (
    <>
      <Navbar />
      <main className="flex-1 px-4 py-6 max-w-4xl mx-auto w-full">
        <h1 className="text-2xl font-bold mb-6 flex items-center gap-2">
          <Shield className="w-6 h-6" style={{ color: "var(--primary)" }} />
          Role Management
        </h1>

        <div
          className="p-6 rounded-xl mb-6 space-y-4"
          style={{ background: "var(--surface)", border: "1px solid var(--border)" }}
        >
          <div>
            <label htmlFor="roles-target-uid" className="block text-sm font-semibold mb-2">
              Target User UID *
            </label>
            <input
              id="roles-target-uid"
              type="text"
              value={targetUid}
              onChange={(e) => setTargetUid(e.target.value)}
              placeholder="e.g. zTx9Pq..."
              className="w-full min-h-[44px] p-3 rounded-lg border"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            />
            <p className="text-xs mt-1.5" style={{ color: "var(--text-secondary)" }}>
              *Phone/Email lookup must be done via Firebase Console for security until the User
              Directory API is built.
            </p>
          </div>

          <div>
            <label htmlFor="roles-merchant-id" className="block text-sm font-semibold mb-2">
              Branch ID (merchantId)
            </label>
            <input
              id="roles-merchant-id"
              type="text"
              value={merchantId}
              onChange={(e) => setMerchantId(e.target.value)}
              placeholder="e.g. demo-merchant-1"
              className="w-full min-h-[44px] p-3 rounded-lg border"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            />
            <p className="text-xs mt-1.5" style={{ color: "var(--text-secondary)" }}>
              Required for Hotel Admin, Kitchen Staff, and Delivery Rider assignments. Validated
              server-side against existing merchants.
            </p>
          </div>

          {apiError && (
            <div
              role="alert"
              className="flex items-start gap-2 p-3 rounded-lg text-sm font-medium"
              style={{ background: "var(--error-light, #fef2f2)", color: "var(--error)" }}
            >
              <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
              <span>{apiError}</span>
            </div>
          )}

          {roleResult && (
            <div
              role="status"
              className="flex items-start gap-2 p-3 rounded-lg text-sm font-medium"
              style={{ background: "var(--accent-light, #ecfdf5)", color: "var(--accent)" }}
            >
              <Check className="w-4 h-4 mt-0.5 flex-shrink-0" aria-hidden="true" />
              <span>
                Updated {String(roleResult.action)} for {String(roleResult.targetUid)}
                {roleResult.merchantId ? ` (branch: ${String(roleResult.merchantId)})` : ""}
              </span>
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {/* Hotel Admin Controls */}
          <div
            className="p-5 rounded-xl border"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <h2 className="font-bold mb-4 border-b pb-2">Hotel Admin Controls</h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleAction("grant", { role: "hotel_admin", requiresMerchantId: true })
                }
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-emerald-100 text-emerald-800 rounded-lg font-semibold hover:bg-emerald-200 transition-all disabled:opacity-50"
              >
                {loading ? <Loader2 className="w-4 h-4 animate-spin mx-auto" /> : "Grant Hotel Admin"}
              </button>
            </div>
          </div>

          {/* Kitchen Staff Controls */}
          <div
            className="p-5 rounded-xl border"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <h2 className="font-bold mb-4 border-b pb-2">Kitchen Staff Controls</h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleAction("grant", { role: "merchant_staff", requiresMerchantId: true })
                }
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-blue-100 text-blue-800 rounded-lg font-semibold hover:bg-blue-200 transition-all disabled:opacity-50"
              >
                Grant Kitchen Staff
              </button>
              <button
                type="button"
                onClick={() => void handleAction("revoke_staff")}
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-red-100 text-red-700 rounded-lg font-semibold hover:bg-red-200 transition-all disabled:opacity-50"
              >
                Revoke Staff
              </button>
            </div>
          </div>

          {/* Delivery Rider Controls */}
          <div
            className="p-5 rounded-xl border"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <h2 className="font-bold mb-4 border-b pb-2">Rider Controls</h2>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() =>
                  void handleAction("assign_rider", { requiresMerchantId: true })
                }
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-green-100 text-green-700 rounded-lg font-semibold hover:bg-green-200 transition-all disabled:opacity-50"
              >
                Assign Rider
              </button>
              <button
                type="button"
                onClick={() => void handleAction("revoke_rider")}
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-red-100 text-red-700 rounded-lg font-semibold hover:bg-red-200 transition-all disabled:opacity-50"
              >
                Revoke Rider
              </button>
            </div>
          </div>

          {/* Platform Admin & Full Revoke Controls */}
          <div
            className="p-5 rounded-xl border"
            style={{ background: "var(--bg)", borderColor: "var(--border)" }}
          >
            <h2 className="font-bold mb-4 border-b pb-2">Admin &amp; Full Revoke Controls</h2>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={() => void handleAction("grant", { role: "super_admin" })}
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-purple-100 text-purple-700 rounded-lg font-semibold hover:bg-purple-200 transition-all disabled:opacity-50"
              >
                Grant Admin
              </button>
              <button
                type="button"
                onClick={() => void handleAction("demote")}
                disabled={loading}
                className="flex-1 min-h-[44px] py-2 px-3 bg-gray-200 text-gray-700 rounded-lg font-semibold hover:bg-gray-300 transition-all disabled:opacity-50"
              >
                Demote Admin
              </button>
              <button
                type="button"
                onClick={() => void handleAction("revoke")}
                disabled={loading}
                className="w-full min-h-[44px] py-2 px-3 bg-red-600 text-white rounded-lg font-semibold hover:bg-red-700 transition-all disabled:opacity-50"
              >
                Revoke All Roles &amp; Sessions
              </button>
            </div>
          </div>
        </div>
      </main>
    </>
  );
}
