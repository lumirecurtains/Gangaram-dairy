"use client";

import { useCallback, useEffect, useState } from "react";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Modal } from "@/lib/components/common/Modal";
import { useAuth } from "@/lib/contexts";
import { Loader2, Store, Plus, Trash2, RefreshCw, AlertCircle } from "lucide-react";
import { showToast } from "@/lib/components/common/Toast";

interface CouponListItem {
  couponCode: string;
  merchantId: string | null;
  discountPercent: number;
  maxUsesTotal: number;
  maxUsesPerUser: number;
  usesCount: number;
  expiresAt: number | null;
  isActive: boolean;
  scope: string;
  timeWindowStart: string | null;
  timeWindowEnd: string | null;
  updatedAt: number | null;
}

export default function AdminCouponsPage() {
  const { user } = useAuth();
  const [loading, setLoading] = useState(false);
  const [couponCode, setCouponCode] = useState("");
  const [discountPercent, setDiscountPercent] = useState<number>(10);
  const [maxUsesTotal, setMaxUsesTotal] = useState<number>(100);
  const [maxUsesPerUser, setMaxUsesPerUser] = useState<number>(1);
  const [expiresInDays, setExpiresInDays] = useState<number>(30);
  const [merchantId, setMerchantId] = useState("");

  const [coupons, setCoupons] = useState<CouponListItem[]>([]);
  const [listLoading, setListLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [listError, setListError] = useState<string | null>(null);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [hasMore, setHasMore] = useState(false);

  const [deleteModalOpen, setDeleteModalOpen] = useState(false);
  const [deleteCode, setDeleteCode] = useState("");
  const [deleting, setDeleting] = useState(false);

  const fetchCoupons = useCallback(
    async (cursor: string | null = null) => {
      if (!user) {
        setListLoading(false);
        return;
      }
      if (cursor) {
        setLoadingMore(true);
      } else {
        setListLoading(true);
      }
      setListError(null);

      try {
        const token = await user.getIdToken();
        const params = new URLSearchParams({ limit: "25" });
        if (cursor) params.set("cursor", cursor);

        const res = await fetch(`/api/v1/promotions/coupons?${params.toString()}`, {
          headers: { Authorization: `Bearer ${token}` },
          cache: "no-store",
        });
        const data = (await res.json()) as {
          coupons?: CouponListItem[];
          nextCursor?: string | null;
          hasMore?: boolean;
          error?: string;
        };
        if (!res.ok) {
          throw new Error(data.error || "Failed to load coupons");
        }

        const fetched = Array.isArray(data.coupons) ? data.coupons : [];
        setCoupons((prev) => (cursor ? [...prev, ...fetched] : fetched));
        setNextCursor(typeof data.nextCursor === "string" ? data.nextCursor : null);
        setHasMore(Boolean(data.hasMore));
      } catch (err: unknown) {
        setListError(err instanceof Error ? err.message : "Failed to load coupons");
      } finally {
        setListLoading(false);
        setLoadingMore(false);
      }
    },
    [user]
  );

  useEffect(() => {
    void fetchCoupons(null);
  }, [fetchCoupons]);

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!couponCode) return showToast("Coupon code required", "error");

    setLoading(true);
    try {
      const token = await user?.getIdToken();
      const expiresAt = Date.now() + expiresInDays * 24 * 60 * 60 * 1000;

      const res = await fetch("/api/v1/promotions/coupons", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          action: "create",
          couponCode: couponCode.trim().toUpperCase(),
          merchantId: merchantId.trim() || null,
          discountPercent,
          maxUsesTotal,
          maxUsesPerUser,
          expiresAt,
          isActive: true,
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      showToast("Coupon created successfully", "success");
      setCouponCode("");
      await fetchCoupons(null);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to create coupon", "error");
    } finally {
      setLoading(false);
    }
  };

  const handleConfirmDelete = async (e: React.FormEvent) => {
    e.preventDefault();
    const normalized = deleteCode.trim().toUpperCase();
    if (!normalized) {
      showToast("Enter a coupon code to delete", "error");
      return;
    }

    setDeleting(true);
    try {
      const token = await user?.getIdToken();
      const res = await fetch("/api/v1/promotions/coupons", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "delete", couponCode: normalized }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      showToast(`Coupon ${normalized} deleted`, "success");
      setDeleteCode("");
      setDeleteModalOpen(false);
      await fetchCoupons(null);
    } catch (err: unknown) {
      showToast(err instanceof Error ? err.message : "Failed to delete coupon", "error");
    } finally {
      setDeleting(false);
    }
  };

  const openDeleteForCode = (code: string) => {
    setDeleteCode(code);
    setDeleteModalOpen(true);
  };

  const nowMs = Date.now();

  return (
    <>
      <Navbar />
      <main
        id="main-content"
        tabIndex={-1}
        className="flex-1 px-4 py-6 max-w-4xl mx-auto w-full space-y-6 focus:outline-none"
      >
        <div className="flex justify-between items-center gap-3">
          <h1 className="text-2xl font-bold flex items-center gap-2">
            <Store className="w-6 h-6" style={{ color: "var(--primary)" }} aria-hidden="true" />
            Coupons &amp; Loyalty
          </h1>
          <button
            type="button"
            onClick={() => {
              setDeleteCode("");
              setDeleteModalOpen(true);
            }}
            aria-label="Delete Coupon"
            className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 py-2 rounded-xl text-sm font-semibold border hover:opacity-85"
            style={{
              background: "var(--error-light)",
              borderColor: "var(--error)",
              color: "var(--error)",
            }}
          >
            <Trash2 className="w-4 h-4" aria-hidden="true" /> Delete Coupon
          </button>
        </div>

        <form
          onSubmit={handleCreate}
          className="p-6 rounded-xl border space-y-4"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <h2 className="font-bold text-lg mb-4">Create New Coupon</h2>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div>
              <label htmlFor="coupon-code" className="block text-sm font-semibold mb-1">
                Coupon Code
              </label>
              <input
                id="coupon-code"
                type="text"
                value={couponCode}
                onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
                required
                className="w-full min-h-[44px] p-3 rounded-lg border outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                placeholder="e.g. SAVE20"
              />
            </div>
            <div>
              <label htmlFor="coupon-discount-percent" className="block text-sm font-semibold mb-1">
                Discount %
              </label>
              <input
                id="coupon-discount-percent"
                type="number"
                min="1"
                max="100"
                value={discountPercent}
                onChange={(e) => setDiscountPercent(Number(e.target.value))}
                required
                className="w-full min-h-[44px] p-3 rounded-lg border outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
            </div>
            <div>
              <label htmlFor="coupon-max-uses-total" className="block text-sm font-semibold mb-1">
                Max Uses Total
              </label>
              <input
                id="coupon-max-uses-total"
                type="number"
                min="1"
                value={maxUsesTotal}
                onChange={(e) => setMaxUsesTotal(Number(e.target.value))}
                required
                className="w-full min-h-[44px] p-3 rounded-lg border outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
            </div>
            <div>
              <label htmlFor="coupon-max-uses-per-user" className="block text-sm font-semibold mb-1">
                Max Uses Per User
              </label>
              <input
                id="coupon-max-uses-per-user"
                type="number"
                min="1"
                value={maxUsesPerUser}
                onChange={(e) => setMaxUsesPerUser(Number(e.target.value))}
                required
                className="w-full min-h-[44px] p-3 rounded-lg border outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
            </div>
            <div>
              <label htmlFor="coupon-expires-days" className="block text-sm font-semibold mb-1">
                Expires In (Days)
              </label>
              <input
                id="coupon-expires-days"
                type="number"
                min="1"
                value={expiresInDays}
                onChange={(e) => setExpiresInDays(Number(e.target.value))}
                required
                className="w-full min-h-[44px] p-3 rounded-lg border outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              />
            </div>
            <div>
              <label htmlFor="coupon-merchant-id" className="block text-sm font-semibold mb-1">
                Merchant ID (Optional)
              </label>
              <input
                id="coupon-merchant-id"
                type="text"
                value={merchantId}
                onChange={(e) => setMerchantId(e.target.value)}
                className="w-full min-h-[44px] p-3 rounded-lg border outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                placeholder="Leave empty for global"
              />
            </div>
          </div>

          <button
            type="submit"
            disabled={loading}
            className="mt-4 min-h-[44px] px-6 py-3 rounded-xl font-bold text-white transition-all flex items-center justify-center gap-2 w-full md:w-auto"
            style={{ background: "var(--primary-fill)" }}
          >
            {loading ? (
              <Loader2 className="w-5 h-5 animate-spin" aria-hidden="true" />
            ) : (
              <>
                <Plus className="w-5 h-5" aria-hidden="true" /> Create Coupon
              </>
            )}
          </button>
        </form>

        {/* Paginated Existing Coupons Table */}
        <section
          aria-labelledby="existing-coupons-heading"
          className="p-6 rounded-xl border space-y-4"
          style={{ background: "var(--surface)", borderColor: "var(--border)" }}
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 id="existing-coupons-heading" className="font-bold text-lg">
                Existing Coupons
              </h2>
              {!listLoading && !listError && (
                <p className="text-xs mt-0.5" style={{ color: "var(--text-secondary)" }}>
                  {hasMore
                    ? `Showing ${coupons.length} coupons (more available)`
                    : `Showing all ${coupons.length} coupons`}
                </p>
              )}
            </div>
            <button
              type="button"
              disabled={listLoading || loadingMore}
              onClick={() => void fetchCoupons(null)}
              className="inline-flex items-center gap-1.5 min-h-[44px] px-3.5 rounded-xl text-xs font-semibold border hover:opacity-85 disabled:opacity-50"
              style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            >
              <RefreshCw className={`w-3.5 h-3.5 ${listLoading ? "animate-spin" : ""}`} aria-hidden="true" />
              Refresh
            </button>
          </div>

          {listLoading ? (
            <div className="flex items-center justify-center py-10 gap-2 text-sm" role="status">
              <Loader2 className="w-5 h-5 animate-spin" style={{ color: "var(--primary)" }} aria-hidden="true" />
              <span style={{ color: "var(--text-secondary)" }}>Loading coupons...</span>
            </div>
          ) : listError ? (
            <div
              role="alert"
              className="p-4 rounded-xl border flex flex-col sm:flex-row sm:items-center justify-between gap-3"
              style={{ background: "var(--error-light)", borderColor: "var(--error)" }}
            >
              <div className="flex items-center gap-2 text-sm font-medium" style={{ color: "var(--error)" }}>
                <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
                <span>{listError}</span>
              </div>
              <button
                type="button"
                onClick={() => void fetchCoupons(null)}
                className="inline-flex items-center justify-center min-h-[44px] px-4 rounded-xl text-xs font-bold text-white flex-shrink-0"
                style={{ background: "var(--primary-fill)" }}
              >
                Retry
              </button>
            </div>
          ) : coupons.length === 0 ? (
            <p className="text-sm py-6 text-center" style={{ color: "var(--text-secondary)" }}>
              No coupons created yet.
            </p>
          ) : (
            <>
              <div className="overflow-x-auto rounded-xl border" style={{ borderColor: "var(--border)" }}>
                <table className="w-full text-left text-sm">
                  <thead>
                    <tr className="border-b" style={{ borderColor: "var(--border)", background: "var(--bg)" }}>
                      <th scope="col" className="p-3 font-semibold">Code</th>
                      <th scope="col" className="p-3 font-semibold">Discount</th>
                      <th scope="col" className="p-3 font-semibold">Scope</th>
                      <th scope="col" className="p-3 font-semibold">Usage</th>
                      <th scope="col" className="p-3 font-semibold">Status</th>
                      <th scope="col" className="p-3 font-semibold">Expires</th>
                      <th scope="col" className="p-3 font-semibold text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {coupons.map((coupon) => {
                      const isExpired = coupon.expiresAt !== null && coupon.expiresAt <= nowMs;
                      const statusLabel = isExpired
                        ? "Expired"
                        : coupon.isActive
                          ? "Active"
                          : "Inactive";
                      const badgeStyle = isExpired
                        ? { background: "var(--error-light)", color: "var(--error)" }
                        : coupon.isActive
                          ? { background: "var(--accent-light)", color: "var(--accent)" }
                          : { background: "var(--surface-muted)", color: "var(--text-secondary)" };

                      return (
                        <tr
                          key={coupon.couponCode}
                          className="border-b last:border-0"
                          style={{ borderColor: "var(--border)" }}
                        >
                          <td className="p-3 font-mono font-bold">{coupon.couponCode}</td>
                          <td className="p-3 font-semibold tabular-nums">{coupon.discountPercent}%</td>
                          <td className="p-3 font-mono text-xs">
                            {coupon.merchantId ? coupon.merchantId : "Global"}
                          </td>
                          <td className="p-3 tabular-nums">
                            {coupon.usesCount} / {coupon.maxUsesTotal}
                          </td>
                          <td className="p-3">
                            <span
                              className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold"
                              style={badgeStyle}
                            >
                              {statusLabel}
                            </span>
                          </td>
                          <td className="p-3 text-xs tabular-nums" style={{ color: "var(--text-secondary)" }}>
                            {coupon.expiresAt ? new Date(coupon.expiresAt).toLocaleDateString() : "—"}
                          </td>
                          <td className="p-3 text-right">
                            <button
                              type="button"
                              onClick={() => openDeleteForCode(coupon.couponCode)}
                              aria-label={`Delete coupon ${coupon.couponCode}`}
                              className="inline-flex items-center gap-1 min-h-[44px] px-3 rounded-lg text-xs font-semibold border hover:opacity-85"
                              style={{
                                background: "var(--error-light)",
                                borderColor: "var(--error)",
                                color: "var(--error)",
                              }}
                            >
                              <Trash2 className="w-3.5 h-3.5" aria-hidden="true" />
                              Delete
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {hasMore && (
                <div className="pt-2">
                  <button
                    type="button"
                    disabled={loadingMore || !nextCursor}
                    onClick={() => void fetchCoupons(nextCursor)}
                    className="w-full min-h-[44px] py-2.5 px-4 rounded-xl text-sm font-bold border transition-all hover:opacity-90 disabled:opacity-50 inline-flex items-center justify-center gap-2"
                    style={{
                      background: "var(--bg)",
                      borderColor: "var(--border)",
                      color: "var(--text)",
                    }}
                  >
                    {loadingMore && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
                    {loadingMore ? "Loading more..." : "Load More Coupons"}
                  </button>
                </div>
              )}
            </>
          )}
        </section>
      </main>

      {/* Accessible Coupon Delete Modal */}
      <Modal
        isOpen={deleteModalOpen}
        onClose={() => {
          if (!deleting) {
            setDeleteModalOpen(false);
            setDeleteCode("");
          }
        }}
        title="Delete Coupon"
      >
        <form onSubmit={handleConfirmDelete} className="space-y-4">
          <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
            Enter the exact coupon code to permanently delete it. Customers will no longer be able to apply this code.
          </p>
          <div>
            <label htmlFor="delete-coupon-code" className="block text-xs font-semibold mb-1">
              Coupon Code *
            </label>
            <input
              id="delete-coupon-code"
              type="text"
              required
              value={deleteCode}
              onChange={(e) => setDeleteCode(e.target.value.toUpperCase())}
              placeholder="e.g. SAVE20"
              className="w-full min-h-[44px] px-3 py-2.5 rounded-xl border text-sm font-mono uppercase outline-none focus:border-[var(--primary)]"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
              autoFocus
            />
          </div>
          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              disabled={deleting}
              onClick={() => {
                setDeleteModalOpen(false);
                setDeleteCode("");
              }}
              className="inline-flex items-center justify-center min-h-[44px] px-4 py-2 rounded-xl text-sm font-semibold border disabled:opacity-50"
              style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={deleting || !deleteCode.trim()}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] px-5 py-2 rounded-xl text-sm font-bold text-white disabled:opacity-50"
              style={{ background: "var(--error-fill)" }}
            >
              {deleting ? (
                <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />
              ) : (
                <Trash2 className="w-4 h-4" aria-hidden="true" />
              )}
              {deleting ? "Deleting..." : "Confirm Delete"}
            </button>
          </div>
        </form>
      </Modal>
    </>
  );
}
