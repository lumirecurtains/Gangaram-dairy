"use client";

import { useRouter } from "next/navigation";
import { AlertTriangle } from "lucide-react";
import { useCart, type PendingMerchantSwitch } from "@/lib/contexts/CartContext";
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

  const incomingCount = pendingSwitch.incomingItems.reduce((sum, i) => sum + i.qty, 0);
  const previewNames = pendingSwitch.incomingItems
    .slice(0, 3)
    .map((item) => `${item.qty}x ${item.name}`)
    .join(", ");
  const remainingTypes = pendingSwitch.incomingItems.length - 3;

  return (
    <Modal
      isOpen={true}
      onClose={() => onCancel(pendingSwitch.requestId)}
      title="Replace cart items?"
    >
      <div className="space-y-4">
        <div
          className="flex items-start gap-3 p-3.5 rounded-xl"
          style={{ background: "var(--warning-light)", color: "var(--warning)" }}
        >
          <AlertTriangle className="w-5 h-5 mt-0.5 flex-shrink-0" aria-hidden="true" />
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
          className="p-3.5 rounded-xl space-y-1 text-sm"
          style={{ background: "var(--bg)", border: "1px solid var(--border)" }}
        >
          <p style={{ color: "var(--text-secondary)" }}>
            Start fresh with{" "}
            <strong style={{ color: "var(--text)" }} className="tabular-nums">
              {incomingCount} {incomingCount === 1 ? "item" : "items"}
            </strong>{" "}
            from <strong style={{ color: "var(--text)" }}>{pendingSwitch.targetMerchantName}</strong>?
          </p>
          {previewNames && (
            <p className="text-xs" style={{ color: "var(--text-secondary)" }}>
              {previewNames}
              {remainingTypes > 0 ? ` +${remainingTypes} more` : ""}
            </p>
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
            style={{ background: "var(--primary)" }}
          >
            Start Fresh
          </button>
        </div>
      </div>
    </Modal>
  );
}

export function MerchantSwitchModal() {
  const { pendingSwitch, confirmMerchantSwitch, cancelMerchantSwitch } = useCart();
  const router = useRouter();

  const handleConfirm = (requestId: string) => {
    const targetName = pendingSwitch?.targetMerchantName;
    const source = pendingSwitch?.source;
    const confirmed = confirmMerchantSwitch(requestId);
    if (!confirmed) return;

    showToast(
      targetName ? `Cart updated with items from ${targetName}` : "Cart updated",
      "success"
    );

    if (source === "reorder") {
      router.push("/cart");
    }
  };

  return (
    <MerchantSwitchModalView
      pendingSwitch={pendingSwitch}
      onCancel={cancelMerchantSwitch}
      onConfirm={handleConfirm}
    />
  );
}
