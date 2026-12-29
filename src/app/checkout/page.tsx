"use client";

import { useState, useEffect, useRef } from "react";
import { useRouter } from "next/navigation";
import { useAuth, useCart, useLocation } from "@/lib/contexts";
import { Navbar } from "@/lib/components/layout/Navbar";
import { Footer } from "@/lib/components/layout/Footer";
import { BottomNav } from "@/lib/components/layout/BottomNav";
import { showToast } from "@/lib/components/common/Toast";
import { IndianRupee, ArrowLeft, Loader2, CreditCard, CheckCircle, AlertCircle, ShoppingCart as CartIcon } from "lucide-react";
import { AddressSelector } from "@/lib/components/address/AddressSelector";
import type { AddressData } from "@/lib/components/address/AddressForm";
import {
  extractLegacyAddressDraft,
  isValidAddressPincode,
  normalizeSavedAddresses,
  removeSavedAddress,
  setDefaultSavedAddress,
  toOrderDeliveryAddress,
  upsertSavedAddress,
  type SavedAddress,
  type SavedAddressInput,
} from "@/lib/address/addressHelpers";
import { getFirebaseFirestore } from "@/lib/firebase";
import { collection, doc, getDoc, getDocs, setDoc } from "firebase/firestore";
import { PaymentSummary } from "@/lib/components/order/PaymentSummary";
import Link from "next/link";
import { PLATFORM_CONFIG } from "@/lib/config/constants";
import {
  evaluateCheckoutBranchEligibility,
} from "@/lib/location/branchSwitchHelpers";
import { revalidateOrderItemsForReorder } from "@/lib/order/reorderHelpers";
import { RazorpayScript } from "@/lib/components/payment/RazorpayScript";
import type { TogetherMenuItem } from "@/lib/together/togetherHelpers";
import {
  MAX_ITEM_COOKING_NOTES_LENGTH,
  MAX_ORDER_NOTES_LENGTH,
} from "@/lib/kitchen/chefOwnership";
import { composeOrderNotesWithDiscreet } from "@/lib/together/togetherHelpers";
import {
  MAX_SURPRISE_NOTE_LENGTH,
  SURPRISE_NOTE_PRESETS,
} from "@/lib/together/trackingMagic";

export default function CheckoutPage() {
  const { user, loading: authLoading } = useAuth();
  const { items, merchantId, merchantName, subTotal, clearCart, queueLocationBranchSwitch } = useCart();
  const {
    status: locationStatus,
    location: activeLocation,
    resolvedBranch,
    selectSavedAddress,
  } = useLocation();
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [switchingBranch, setSwitchingBranch] = useState(false);
  const branchSwitchSeqRef = useRef(0);
  const orderAttempt = useRef<{ fingerprint: string; key: string } | null>(null);

  const [savedAddresses, setSavedAddresses] = useState<SavedAddress[]>([]);
  const [selectedAddressId, setSelectedAddressId] = useState<string | null>(null);
  const [legacyDraft, setLegacyDraft] = useState<SavedAddressInput | null>(null);
  const [addressLoading, setAddressLoading] = useState(true);

  const lastSyncedLocationKeyRef = useRef<string | null>(null);
  const activeLocationRef = useRef(activeLocation);
  activeLocationRef.current = activeLocation;

  useEffect(() => {
    if (!authLoading && !user) {
      router.replace("/login?redirect=" + encodeURIComponent("/checkout"));
    }
  }, [authLoading, user, router]);

  useEffect(() => {
    if (authLoading || !user) return;
    let active = true;
    const fetchAddr = async () => {
      try {
        const db = getFirebaseFirestore();
        const snap = await getDoc(doc(db, "users", user.uid));
        if (!active) return;

        if (snap.exists()) {
          const data = snap.data() as Record<string, unknown>;
          const normalized = normalizeSavedAddresses(data.addresses);
          setSavedAddresses(normalized);

          if (normalized.length > 0) {
            const preferredId = activeLocationRef.current?.savedAddressId;
            const matched = preferredId
              ? normalized.find((a) => a.id === preferredId)
              : undefined;
            setSelectedAddressId((matched ?? normalized[0]).id);
            setLegacyDraft(null);
          } else {
            setSelectedAddressId(null);
            const legacy = extractLegacyAddressDraft(data);
            if (legacy) {
              setLegacyDraft(legacy);
            } else if (activeLocationRef.current) {
              const loc = activeLocationRef.current;
              setLegacyDraft({
                label: "Home",
                flat: "",
                street: loc.area ?? "",
                city: loc.city ?? "",
                pincode: loc.pincode ?? "",
                landmark: "",
                lat: loc.lat,
                lng: loc.lng,
              });
            }
          }
        } else {
          setSavedAddresses([]);
          setSelectedAddressId(null);
          if (activeLocationRef.current) {
            const loc = activeLocationRef.current;
            setLegacyDraft({
              label: "Home",
              flat: "",
              street: loc.area ?? "",
              city: loc.city ?? "",
              pincode: loc.pincode ?? "",
              landmark: "",
              lat: loc.lat,
              lng: loc.lng,
            });
          }
        }
      } catch (err) {
        console.error("Failed to load address:", err);
      } finally {
        if (active) setAddressLoading(false);
      }
    };
    void fetchAddr();
    return () => {
      active = false;
    };
  }, [authLoading, user]);

  const selectedAddress: SavedAddress | null =
    savedAddresses.find((a) => a.id === selectedAddressId) ?? savedAddresses[0] ?? null;

  // Synchronize selected checkout address with Batch 3's LocationContext
  // (LocationContext's monotonic activeRequestId prevents stale async resolutions from overwriting newer selections)
  useEffect(() => {
    if (addressLoading || !selectedAddress) return;
    const syncKey = `${selectedAddress.id}|${selectedAddress.pincode}|${selectedAddress.lat ?? ""}|${selectedAddress.lng ?? ""}|${selectedAddress.street}|${selectedAddress.city}`;
    if (lastSyncedLocationKeyRef.current === syncKey) return;
    lastSyncedLocationKeyRef.current = syncKey;

    const idx = savedAddresses.findIndex((a) => a.id === selectedAddress.id);
    void selectSavedAddress(selectedAddress, idx >= 0 ? idx : 0);
  }, [addressLoading, selectedAddress, savedAddresses, selectSavedAddress]);

  const handleSaveAddress = async (
    newAddr: AddressData,
    options?: { makeDefault?: boolean }
  ) => {
    if (!user) {
      const err = new Error("Please login to save your address.");
      showToast(err.message, "error");
      throw err;
    }
    const result = upsertSavedAddress(savedAddresses, newAddr, {
      makeDefault: options?.makeDefault,
    });
    if (!result.ok) {
      showToast(result.error, "error");
      throw new Error(result.error);
    }
    try {
      const db = getFirebaseFirestore();
      // Merge only `addresses`; legacy `user.address` and all other profile fields stay untouched.
      await setDoc(doc(db, "users", user.uid), {
        addresses: result.addresses,
      }, { merge: true });
      setSavedAddresses(result.addresses);
      setSelectedAddressId(result.saved.id);
      setLegacyDraft(null);
      showToast("Address saved!", "success");
    } catch (err) {
      console.error("Failed to save address:", err);
      showToast("Failed to save address. Please try again.", "error");
      throw err;
    }
  };

  const handleDeleteAddress = async (addressId: string) => {
    if (!user) {
      const err = new Error("Please login to manage your addresses.");
      showToast(err.message, "error");
      throw err;
    }
    const nextAddresses = removeSavedAddress(savedAddresses, addressId);
    try {
      const db = getFirebaseFirestore();
      await setDoc(doc(db, "users", user.uid), { addresses: nextAddresses }, { merge: true });
      setSavedAddresses(nextAddresses);
      setSelectedAddressId((prev) =>
        prev === addressId ? (nextAddresses[0]?.id ?? null) : prev
      );
      showToast("Address removed", "success");
    } catch (err) {
      console.error("Failed to delete address:", err);
      showToast("Failed to remove address. Please try again.", "error");
      throw err;
    }
  };

  const handleSetDefaultAddress = async (addressId: string) => {
    if (!user) {
      const err = new Error("Please login to manage your addresses.");
      showToast(err.message, "error");
      throw err;
    }
    const nextAddresses = setDefaultSavedAddress(savedAddresses, addressId);
    try {
      const db = getFirebaseFirestore();
      await setDoc(doc(db, "users", user.uid), { addresses: nextAddresses }, { merge: true });
      setSavedAddresses(nextAddresses);
      setSelectedAddressId(addressId);
      showToast("Default address updated", "success");
    } catch (err) {
      console.error("Failed to set default address:", err);
      showToast("Failed to update default address. Please try again.", "error");
      throw err;
    }
  };

  const [couponCode, setCouponCode] = useState("");
  const [discountPercent, setDiscountPercent] = useState(0);
  const [couponError, setCouponError] = useState("");
  const [validatingCoupon, setValidatingCoupon] = useState(false);
  const [orderNotes, setOrderNotes] = useState("");
  const [discreetMode, setDiscreetMode] = useState(false);
  const [surpriseNote, setSurpriseNote] = useState("");
  const [itemNotes, setItemNotes] = useState<Record<string, string>>({});



  const handleApplyCoupon = async () => {
    if (!couponCode) return;
    setValidatingCoupon(true);
    setCouponError("");
    setDiscountPercent(0);

    try {
      const token = await user?.getIdToken();
      const res = await fetch("/api/v1/promotions/coupons/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({
          couponCode,
          merchantId: merchantId,
          items: items.map(i => ({ itemId: i.itemId, qty: i.qty })),
        }),
      });

      const data = await res.json();
      if (!res.ok) throw new Error(data.error);

      if (data.valid) {
        setDiscountPercent(data.discountPercent);
        showToast("Coupon applied!", "success");
      } else {
        setCouponError(data.reason);
      }
    } catch (err: any) {
      setCouponError(err.message || "Failed to validate coupon");
    } finally {
      setValidatingCoupon(false);
    }
  };

  const discountAmount = Math.floor(subTotal * (discountPercent / 100));
  const netSubTotal = subTotal - discountAmount;
  const deliveryFee = PLATFORM_CONFIG.DELIVERY_FEE;
  const grandTotal = netSubTotal + deliveryFee;

  const checkoutBranchEligibility = evaluateCheckoutBranchEligibility({
    locationStatus,
    resolvedBranch,
    cartMerchantId: merchantId,
    cartItemCount: items.length,
  });

  const handleCheckoutBranchSwitch = async () => {
    if (!resolvedBranch || !merchantId || resolvedBranch.merchantId === merchantId || switchingBranch) {
      return;
    }
    const mySeq = ++branchSwitchSeqRef.current;
    setSwitchingBranch(true);
    try {
      const db = getFirebaseFirestore();
      const menuSnap = await getDocs(
        collection(db, `merchants/${resolvedBranch.merchantId}/menus`)
      );
      if (mySeq !== branchSwitchSeqRef.current) return;

      const liveMenu: TogetherMenuItem[] = menuSnap.docs.map(
        (d) => ({ id: d.id, ...(d.data() as Omit<TogetherMenuItem, "id">) }) as TogetherMenuItem
      );
      const revalidated = revalidateOrderItemsForReorder(items, liveMenu);
      queueLocationBranchSwitch({
        targetMerchantId: resolvedBranch.merchantId,
        targetMerchantName: resolvedBranch.branchName,
        validItems: revalidated.validItems,
        removedItems: revalidated.removedItems,
        priceChanges: revalidated.priceChanges,
      });
    } catch (err) {
      console.error("Failed to revalidate cart for branch switch:", err);
      showToast("Unable to check menu availability at the new branch. Please try again.", "error");
    } finally {
      if (mySeq === branchSwitchSeqRef.current) {
        setSwitchingBranch(false);
      }
    }
  };

  const handlePlaceOrder = async () => {
    if (!selectedAddress) {
      showToast("Please add and save a delivery address before placing your order.", "error");
      return;
    }

    if (!checkoutBranchEligibility.allowed) {
      showToast(checkoutBranchEligibility.message, "error");
      return;
    }

    // Validate required fields & strict 6-digit Indian pincode
    const requiredCheck: Array<[string, string]> = [
      ["Flat / House / Apt", selectedAddress.flat],
      ["Street / Area", selectedAddress.street],
      ["City", selectedAddress.city],
      ["Pincode", selectedAddress.pincode],
    ];
    const missing = requiredCheck.filter(([, v]) => !v?.trim()).map(([label]) => label);
    if (missing.length > 0) {
      showToast(`Please fill in: ${missing.join(", ")}`, "error");
      return;
    }
    if (!isValidAddressPincode(selectedAddress.pincode)) {
      showToast("Please enter a valid 6-digit Indian delivery pincode.", "error");
      return;
    }

    if (!user) {
      showToast("Please login first", "error");
      router.push("/login");
      return;
    }

    if (items.length === 0) {
      showToast("Cart is empty", "error");
      return;
    }

    // Strip UI-only metadata (id, label, isDefault, updatedAtMs) before order submission
    const orderDeliveryAddress = toOrderDeliveryAddress(selectedAddress);

    setLoading(true);
    try {
      const { note: normalizedOrderNotes } = composeOrderNotesWithDiscreet(
        orderNotes,
        discreetMode
      );
      const payload = {
        items: items.map(item => {
          const note = (itemNotes[item.itemId] ?? "").trim();
          return {
            itemId: item.itemId,
            qty: item.qty,
            ...(note ? { cookingNotes: note } : {}),
          };
        }),
        merchantId,
        deliveryAddress: orderDeliveryAddress,
        couponCode: discountPercent > 0 ? couponCode.trim().toUpperCase() : null,
        orderNotes: normalizedOrderNotes,
        surpriseNote: surpriseNote.trim() || null,
      };
      const fingerprint = JSON.stringify(payload);
      if (!orderAttempt.current || orderAttempt.current.fingerprint !== fingerprint) {
        orderAttempt.current = { fingerprint, key: crypto.randomUUID() };
      }
      const idempotencyKey = orderAttempt.current.key;
      const token = await user.getIdToken();
      
      const controller = new AbortController();
      const timeoutId = setTimeout(() => controller.abort(), 30000);

      const res = await fetch("/api/v1/orders", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          "Idempotency-Key": idempotencyKey,
        },
        signal: controller.signal,
        body: JSON.stringify({
          items: payload.items,
          merchantId,
          deliveryAddress: orderDeliveryAddress,
          couponCode: payload.couponCode ?? undefined,
          orderNotes: payload.orderNotes ?? undefined,
          surpriseNote: payload.surpriseNote ?? undefined,
        }),
      });
      clearTimeout(timeoutId);

      if (!res.ok) {
        const errData = await res.json();
        if (res.status < 500 && res.status !== 408 && errData.error !== "Request already processing") orderAttempt.current = null;
        throw new Error(errData.error || "Failed to create order");
      }

      const orderData = await res.json();
      if (orderData.success === false || typeof orderData.orderId !== "string") throw new Error("Order creation was not confirmed");
      orderAttempt.current = null;
      clearCart();
      router.push(`/order/${orderData.orderId}`);
    } catch (err: any) {
      if (err.name === "AbortError") {
        showToast("Order creation timed out. Please try again.", "error");
      } else {
        showToast(err.message || "Something went wrong", "error");
      }
    } finally {
      setLoading(false);
    }
  };

  if (authLoading || !user) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main id="main-content" tabIndex={-1} className="flex-1 flex items-center justify-center px-4 focus:outline-none">
          <div className="flex flex-col items-center gap-3" role="status">
            <Loader2 className="w-8 h-8 animate-spin" style={{ color: "var(--primary)" }} aria-hidden="true" />
            <p className="text-sm" style={{ color: "var(--text-secondary)" }}>
              {authLoading ? "Checking your session..." : "Redirecting to login..."}
            </p>
          </div>
        </main>
      </div>
    );
  }

  if (items.length === 0) {
    return (
      <div className="min-h-screen flex flex-col">
        <Navbar />
        <main id="main-content" tabIndex={-1} className="flex-1 flex items-center justify-center px-4 focus:outline-none">
          <div className="text-center">
            <CartIcon className="w-20 h-20 mx-auto mb-4 opacity-20" style={{ color: "var(--text-secondary)" }} />
            <h2 className="text-xl font-bold mb-2 heading-tight">Your cart is empty</h2>
            <p className="mb-6" style={{ color: "var(--text-secondary)" }}>Add items from the menu to get started.</p>
            <Link href="/" className="inline-flex items-center gap-2 px-6 py-3 rounded-xl text-white font-bold transition-all hover:scale-105 active:scale-[0.98]" style={{ background: "var(--primary-fill)" }}>
              Browse Menu
            </Link>
          </div>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen flex flex-col">
      <RazorpayScript strategy="lazyOnload" />
      <Navbar />
      <main id="main-content" tabIndex={-1} className="flex-1 px-4 py-6 max-w-2xl mx-auto w-full pb-24 focus:outline-none">
        <div className="flex items-center gap-3 mb-6">
          <Link
            href="/cart"
            aria-label="Back to cart"
            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] rounded-lg hover:opacity-80 active:scale-[0.98]"
            style={{ color: "var(--text-secondary)" }}
          >
            <ArrowLeft className="w-5 h-5" aria-hidden="true" />
          </Link>
          <h1 className="text-2xl font-bold heading-tight">Checkout</h1>
        </div>

        {/* Delivery Address */}
        <div className="mb-4 space-y-2">
          {addressLoading ? (
             <div className="rounded-xl p-5" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
               <Loader2 className="w-6 h-6 animate-spin" style={{ color: "var(--primary)" }} />
             </div>
          ) : (
            <AddressSelector
              addresses={savedAddresses}
              selectedAddressId={selectedAddressId}
              legacyDraft={legacyDraft}
              onSelect={(addr) => setSelectedAddressId(addr.id)}
              onSaveAddress={handleSaveAddress}
              onDeleteAddress={handleDeleteAddress}
              onSetDefault={handleSetDefaultAddress}
            />
          )}
          {selectedAddress && locationStatus === "resolving" && (
            <p role="status" className="text-xs px-3 py-2 rounded-lg flex items-center gap-1.5" style={{ background: "var(--surface)", color: "var(--text-secondary)", border: "1px solid var(--border)" }}>
              <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
              Checking delivery availability for pincode {selectedAddress.pincode}...
            </p>
          )}
          {selectedAddress && locationStatus === "unserviceable" && (
            <p role="alert" className="text-xs px-3 py-2 rounded-lg flex items-center gap-1.5 font-medium" style={{ background: "var(--error-light, var(--surface))", color: "var(--error)", border: "1px solid var(--error)" }}>
              <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              We don&apos;t deliver to pincode {selectedAddress.pincode} yet. Please select or add another delivery address.
            </p>
          )}
          {selectedAddress && locationStatus === "branch_offline" && (
            <p role="alert" className="text-xs px-3 py-2 rounded-lg flex items-center gap-1.5 font-medium" style={{ background: "var(--warning-light, var(--surface))", color: "var(--warning)", border: "1px solid var(--border)" }}>
              <AlertCircle className="w-4 h-4 flex-shrink-0" aria-hidden="true" />
              The branch serving pincode {selectedAddress.pincode} is currently offline.
            </p>
          )}
          {selectedAddress &&
            locationStatus === "serviceable" &&
            resolvedBranch &&
            merchantId &&
            resolvedBranch.merchantId !== merchantId && (
              <div
                role="alert"
                className="text-xs p-3 rounded-xl space-y-2 font-medium"
                style={{ background: "var(--warning-light, var(--surface))", color: "var(--warning)", border: "1px solid var(--warning)" }}
              >
                <p className="flex items-start gap-1.5" style={{ color: "var(--text)" }}>
                  <AlertCircle className="w-4 h-4 mt-0.5 flex-shrink-0" style={{ color: "var(--warning)" }} aria-hidden="true" />
                  <span>
                    This address is served by <strong>{resolvedBranch.branchName}</strong>, which
                    differs from your current cart branch ({merchantName || merchantId}).
                  </span>
                </p>
                <button
                  type="button"
                  disabled={switchingBranch}
                  onClick={() => void handleCheckoutBranchSwitch()}
                  className="inline-flex items-center justify-center gap-1.5 min-h-[44px] px-4 rounded-xl text-xs font-bold text-white disabled:opacity-50"
                  style={{ background: "var(--primary-fill)" }}
                >
                  {switchingBranch ? (
                    <>
                      <Loader2 className="w-3.5 h-3.5 animate-spin" aria-hidden="true" />
                      Checking branch menu...
                    </>
                  ) : (
                    `Switch Cart to ${resolvedBranch.branchName}`
                  )}
                </button>
              </div>
            )}
        </div>

        {/* Order Summary */}
        <div className="rounded-xl p-5 mb-4" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <h2 className="font-bold mb-3">Order Summary</h2>
          {items.map((item) => (
            <div key={item.itemId} className="py-1.5 border-b last:border-b-0" style={{ borderColor: "var(--border)" }}>
              <div className="flex justify-between text-sm">
                <span style={{ color: "var(--text-secondary)" }}>{item.name} x{item.qty}</span>
                <span className="font-medium tabular-nums">
                  <IndianRupee className="w-3 h-3 inline" />{item.ourPrice * item.qty}
                </span>
              </div>
              <input
                type="text"
                maxLength={MAX_ITEM_COOKING_NOTES_LENGTH}
                value={itemNotes[item.itemId] ?? ""}
                onChange={(e) =>
                  setItemNotes((prev) => ({ ...prev, [item.itemId]: e.target.value }))
                }
                placeholder={`Cooking note for ${item.name} (optional, max ${MAX_ITEM_COOKING_NOTES_LENGTH} chars)`}
                className="mt-1.5 w-full px-3 py-1.5 rounded-lg border text-xs outline-none focus:border-[var(--primary)]"
                style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
              />
            </div>
          ))}

          {/* Overall Cooking Instructions */}
          <div className="mt-3 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
            <label htmlFor="order-cooking-notes" className="block text-xs font-semibold mb-1" style={{ color: "var(--text-secondary)" }}>
              Kitchen Cooking Notes (Optional)
            </label>
            <textarea
              id="order-cooking-notes"
              rows={2}
              maxLength={MAX_ORDER_NOTES_LENGTH}
              value={orderNotes}
              onChange={(e) => setOrderNotes(e.target.value)}
              placeholder="e.g., Less spicy, no onion/garlic, pack chutney separately"
              className="w-full px-3 py-2 rounded-lg border text-xs outline-none focus:border-[var(--primary)] resize-none"
              style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
            />

            {/* Discreet Mode Optional Request */}
            <label className="mt-3 flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer" style={{ background: "var(--bg)", borderColor: "var(--border)" }}>
              <input
                type="checkbox"
                checked={discreetMode}
                onChange={(e) => setDiscreetMode(e.target.checked)}
                className="mt-0.5 rounded accent-[var(--primary)]"
              />
              <span className="text-xs leading-relaxed">
                <strong className="block" style={{ color: "var(--text)" }}>
                  Discreet Mode (Optional Kitchen Request)
                </strong>
                <span style={{ color: "var(--text-secondary)" }}>
                  Appends a plain-packaging request to your kitchen notes (300-char limit). Subject
                  to restaurant availability; standard order notifications still apply.
                </span>
              </span>
            </label>

            {/* Digital Surprise Note (Optional — Batch 3 Tracking Magic) */}
            <div className="mt-3 pt-3 border-t" style={{ borderColor: "var(--border)" }}>
              <label
                htmlFor="digital-surprise-note"
                className="block text-xs font-semibold mb-1"
                style={{ color: "var(--text-secondary)" }}
              >
                Digital Surprise Note for Partner Tracking (Optional · max {MAX_SURPRISE_NOTE_LENGTH} chars)
              </label>
              <div className="flex flex-wrap gap-1.5 mb-2">
                {SURPRISE_NOTE_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setSurpriseNote(preset)}
                    className="px-2.5 py-1 rounded-full text-[11px] font-medium border hover:border-[var(--primary)] transition-colors"
                    style={{ background: "var(--bg)", borderColor: "var(--border)" }}
                  >
                    {preset.slice(0, 34)}…
                  </button>
                ))}
              </div>
              <textarea
                id="digital-surprise-note"
                rows={2}
                maxLength={MAX_SURPRISE_NOTE_LENGTH}
                value={surpriseNote}
                onChange={(e) => setSurpriseNote(e.target.value)}
                placeholder="Write a sweet Hinglish note shown ONLY on your safe partner tracking link..."
                className="w-full px-3 py-2 rounded-lg border text-xs outline-none focus:border-[var(--primary)] resize-none"
                style={{ background: "var(--bg)", borderColor: "var(--border)", color: "var(--text)" }}
              />
            </div>
          </div>
        </div>

        {/* Payment Summary */}
        <PaymentSummary subTotal={subTotal} deliveryFee={deliveryFee} discount={discountAmount} grandTotal={grandTotal} />

        {/* Coupon */}
        <div className="mt-4 mb-6 p-5 rounded-xl" style={{ background: "var(--surface)", border: "1px solid var(--border)" }}>
          <h3 className="font-bold mb-3 text-sm">Have a Promo Code?</h3>
          <div className="flex gap-2">
            <input
              type="text"
              inputMode="text"
              value={couponCode}
              onChange={(e) => setCouponCode(e.target.value.toUpperCase())}
              placeholder="Enter code"
              disabled={discountPercent > 0}
              className="flex-1 p-3 rounded-lg border text-sm uppercase outline-none focus:border-[var(--primary)]"
              style={{ background: "var(--bg)", borderColor: "var(--border)" }}
            />
            <button
              onClick={discountPercent > 0 ? () => { setDiscountPercent(0); setCouponCode(""); } : handleApplyCoupon}
              disabled={validatingCoupon || (!couponCode && discountPercent === 0)}
              className="min-h-[44px] px-4 rounded-lg font-bold text-sm transition-all text-white hover:opacity-90 disabled:opacity-50"
              style={{ background: discountPercent > 0 ? "var(--error-fill)" : "var(--primary-fill)" }}
            >
              {validatingCoupon ? "..." : discountPercent > 0 ? "Remove" : "Apply"}
            </button>
          </div>
          {couponError && <p className="text-xs mt-2" style={{ color: "var(--error)" }}>{couponError}</p>}
          {discountPercent > 0 && (
            <p className="text-xs mt-2 font-bold" style={{ color: "var(--accent)" }}>
              <CheckCircle className="w-3 h-3 inline mr-1" />{discountPercent}% discount applied!
            </p>
          )}
        </div>

        {/* Place Order */}
        <button
          onClick={handlePlaceOrder}
          disabled={loading || !checkoutBranchEligibility.allowed}
          className="w-full flex items-center justify-center gap-2 py-4 rounded-xl text-white font-bold text-lg transition-all hover:scale-[1.02] hover:shadow-lg disabled:opacity-50 disabled:hover:scale-100 shadow-glow"
          style={{ background: "var(--primary-fill)" }}
        >
          {loading ? (
            <>
              <Loader2 className="w-5 h-5 animate-spin" /> Placing Order...
            </>
          ) : (
            <>
              <CreditCard className="w-5 h-5" /> Place Order · <IndianRupee className="w-4 h-4" />
              {grandTotal}
            </>
          )}
        </button>
      </main>

      <Footer />
      <BottomNav />
    </div>
  );
}
