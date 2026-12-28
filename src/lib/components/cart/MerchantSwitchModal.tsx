"use client";

import { useRouter } from "next/navigation";
import { AlertTriangle, ArrowRightLeft } from "lucide-react";
import {
  useCart,
  type MerchantSwitchSource,
  type PendingMerchantSwitch,
} from "@/lib/contexts/CartContext";

export function resolveMerchantSwitchConfirmRoute(
  source: MerchantSwitchSource | undefined
): string | null {
  if (source === "reorder") return "/cart";
  if (source === "room_checkout") return "/checkout";
  return null;
}
import { useLocation } from "@/lib/contexts";
import { Modal } from "@/lib/components/common/Modal";
import { showToast } from "@/lib/components/common/Toast";

interface MerchantSwitchModalViewProps {
  pendingSwitch: PendingMerchantSwitch | null;
  onCancel: (requestId: string) => void;
  onConfirm: (requestId: string) => void;
}

export function MerchantSwitchModalView({
  pendingSwitch,
  onCancel,
  onConfirm,
}: MerchantSwitchModalViewProps) {
  if (!pendingSwitch) return null;

  const isLocationSwitch = pendingSwitch.source === "location_switch";
  const incomingCount = pendingSwitch.incomingItems.reduce((sum, i) => sum + i.qty, 0);
  const previewNames = pendingSwitch.incomingItems
    .slice(0, 3)
    .map((item) => `${item.qty}x ${item.name}`)
    .join(", ");
  const remainingTypes = pendingSwitch.incomingItems.length - 3;
  const priceChanges = pendingSwitch.priceChanges ?? [];
  const removedItems = pendingSwitch.removedItems ?? [];

  return (
    <Modal
      isOpen={true}
      onClose={() => onCancel(pendingSwitch.requestId)}
      title={isLocationSwitch ? "Switch delivery branch?" : "Replace cart items?"}
    >
      <div className="space-y-4">
        <div
          className="flex items-start gap-3 p-3.5 rounded-xl"
          style={{ background: "var(--warning-light)", color: "var(--warning)" }}
        >
          {isLocationSwitch ? (
            <ArrowRightLeft className="w-5 h-5 mt-0.5 flex-shrink-0" aria-hidden="true" />
          ) : (
            <AlertTriangle className="w-5 h-5 mt-0.5 flex-shrink-0" aria-hidden="true" />
          )}
          <p className="text-sm leading-relaxed" style={{ color: "var(--text)" }}>
            Your cart currently has{" "}
            <strong className="tabular-nums">
              {pendingSwitch.existingItemCount}{" "}
              {pendingSwitch.existingItemCount === 1 ? "item" : "items"}
            </strong>{" "}
            from <strong>{pendingSwitch.existingMerchantName}</strong>.
          </p>
        </div>

        <div
          className="p-3.5 rounded-xl space-y-2 text-sm"
          style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
        >
          {isLocationSwitch ? (
            incomingCount > 0 ? (
              <>
                <p style={{ color: "var(--text-secondary)" }}>
                  Switch to{" "}
                  <strong style={{ color: "var(--text)" }}>
                    {pendingSwitch.targetMerchantName}
                  </strong>{" "}
                  with{" "}
                  <strong style={{ color: "var(--text)" }} className="tabular-nums">
                    {incomingCount} available {incomingCount === 1 ? "item" : "items"}
                  </strong>
                  ?
                </p>
                {previewNames && (
                  <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                    {previewNames}
                    {remainingTypes > 0 ? ` +${remainingTypes} more` : ""}
                  </p>
                )}
              </>
            ) : (
              <p style={{ color: "var(--text-secondary)" }}>
                None of your current cart items are available at{" "}
                <strong style={{ color: "var(--text)" }}>
                  {pendingSwitch.targetMerchantName}
                </strong>
                . Your cart will be cleared to switch branches.
              </p>
            )
          ) : (
            <>
              <p style={{ color: "var(--text-secondary)" }}>
                Start fresh with{" "}
                <strong style={{ color: "var(--text)" }} className="tabular-nums">
                  {incomingCount} {incomingCount === 1 ? "item" : "items"}
                </strong>{" "}
                from{" "}
                <strong style={{ color: "var(--text)" }}>
                  {pendingSwitch.targetMerchantName}
                </strong>
                ?
              </p>
              {previewNames && (
                <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
                  {previewNames}
                  {remainingTypes > 0 ? ` +${remainingTypes} more` : ""}
                </p>
              )}
            </>
          )}

          {priceChanges.length > 0 && (
            <div className="pt-2 border-t space-y-1" style={{ borderColor: "var(--border)" }}>
              <p className="text-xs font-semibold" style={{ color: "var(--text)" }}>
                Updated prices at {pendingSwitch.targetMerchantName}:
              </p>
              <ul className="space-y-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                {priceChanges.map((change) => (
                  <li key={change.itemId} className="tabular-nums">
                    {change.name}: ₹{change.oldPrice} → ₹{change.newPrice}
                  </li>
                ))}
              </ul>
            </div>
          )}

          {removedItems.length > 0 && (
            <div className="pt-2 border-t space-y-1" style={{ borderColor: "var(--border)" }}>
              <p className="text-xs font-semibold" style={{ color: "var(--error)" }}>
                Unavailable items (will be removed):
              </p>
              <ul className="space-y-0.5 text-xs" style={{ color: "var(--text-secondary)" }}>
                {removedItems.map((removed, idx) => (
                  <li key={`${removed.itemId || removed.name}-${idx}`}>
                    {removed.name} — {removed.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        <div className="flex flex-col-reverse sm:flex-row gap-2.5 pt-1">
          <button
            type="button"
            onClick={() => onCancel(pendingSwitch.requestId)}
            className="flex-1 inline-flex items-center justify-center min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold transition-all hover:opacity-85"
            style={{
              background: "var(--bg)",
              color: "var(--text)",
              border: "1px solid var(--border)",
            }}
          >
            Keep Current Cart
          </button>
          <button
            type="button"
            onClick={() => onConfirm(pendingSwitch.requestId)}
            className="flex-1 inline-flex items-center justify-center min-h-[44px] px-4 py-2.5 rounded-xl text-sm font-semibold text-white transition-all hover:opacity-95"
            style={{ background: "var(--primary-fill)" }}
          >
            {isLocationSwitch ? "Switch Branch" : "Start Fresh"}
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function MerchantSwitchModal() {
  const { pendingSwitch, confirmMerchantSwitch, cancelMerchantSwitch } = useCart();
  const { confirmBranchSwitch, cancelBranchSwitch } = useLocation();
  const router = useRouter();

  const handleCancel = (requestId: string) => {
    const source = pendingSwitch?.source;
    cancelMerchantSwitch(requestId);
    if (source === "location_switch") {
      cancelBranchSwitch();
    }
  };

  const handleConfirm = (requestId: string) => {
    const targetName = pendingSwitch?.targetMerchantName;
    const source = pendingSwitch?.source;
    const incomingCount = pendingSwitch?.incomingItems.length ?? 0;
    const confirmed = confirmMerchantSwitch(requestId);
    if (!confirmed) return;

    if (source === "location_switch") {
      confirmBranchSwitch();
      showToast(
        incomingCount > 0
          ? `Switched to ${targetName || "new branch"} with verified live menu items`
          : `Switched to ${targetName || "new branch"} — cart cleared`,
        "success"
      );
      return;
    }

    showToast(
      targetName ? `Cart updated with items from ${targetName}` : "Cart updated",
      "success"
    );

    const nextRoute = resolveMerchantSwitchConfirmRoute(source);
    if (nextRoute) {
      router.push(nextRoute);
    }
  };

  return (
    <MerchantSwitchModalView
      pendingSwitch={pendingSwitch}
      onCancel={handleCancel}
      onConfirm={handleConfirm}
    />
  );
}
