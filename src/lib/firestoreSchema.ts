import type { PackingZone, TasteProfile } from "@/lib/storefront/culinaryMetadata";

// ============================================================
// FIRESTORE SCHEMA — typed interfaces for Gangaram platform
// Module 1 — Database, Rules, Public Storefront Split
// Module 13 — Reviews & Ratings schema added
// Module 18 — Notifications & Communication
// ============================================================

// --- Enums ---

export type OnboardingStatus =
  | "DRAFT"
  | "PENDING_VERIFICATION"
  | "LIVE"
  | "REJECTED"
  | "SUSPENDED"
  | "FROZEN"
  | "DELETED";

export type OrderStatus =
  | "pending_payment"
  | "payment_failed"
  | "paid"
  | "preparing"
  | "ready"
  | "out_for_delivery"
  | "delivered"
  | "cancelled"
  | "refunded";

export type SubscriptionPlan = "BASIC" | "PREMIUM" | "ENTERPRISE";
export type SubscriptionStatus = "ACTIVE" | "PAST_DUE" | "SUSPENDED";

export type UserRole =
  | "customer"
  | "merchant_staff"
  | "hotel_admin"
  | "rider"
  | "support_agent"
  | "super_admin";

export type NotificationType =
  | "order.placed"
  | "payment.success"
  | "payment.failed"
  | "order.accepted"
  | "order.preparing"
  | "order.ready"
  | "rider.assigned"
  | "order.out_for_delivery"
  | "order.delivered"
  | "order.cancelled"
  | "refund.initiated"
  | "refund.completed"
  | "coupon.applied"
  | "admin.new_order"
  | "admin.payment_success"
  | "admin.payment_failed"
  | "admin.new_review"
  | "admin.order_cancelled";

// --- Merchant ---

export interface Merchant {
  ownerUid: string;
  razorpayAccountId: string | null;
  onboardingStatus: OnboardingStatus;
  fssaiNumber?: string;
  gstNumber?: string;
  fssaiCertificateUrl?: string | null;
  gstCertificateUrl?: string | null;
  geoFence?: GeoFence;
  billing?: BillingInfo;
  minimumProfitFloor?: number;
  subscriptionPlan?: SubscriptionPlan;
  subscriptionStatus?: SubscriptionStatus;
  billingCycleAnchor?: FirebaseTimestamp;
  featureFlags?: Record<string, boolean>;
  whiteLabelConfig?: Record<string, unknown> | null;
  enterpriseLicensing?: Record<string, unknown> | null;
  isFrozen?: boolean;
  rejectionReason?: string | null;
  deletedAt?: FirebaseTimestamp | null;
  seoIndexable?: boolean;
  metaTitleOverride?: string | null;
  metaDescriptionOverride?: string | null;
  marketingConfig?: {
    bannersEnabled?: boolean;
    campaignsEnabled?: boolean;
    featuredEnabled?: boolean;
    couponsEnabled?: boolean;
  };
  dispatchGroupId?: string | null;
}

export interface GeoFence {
  lat: number;
  lng: number;
  radiusKm: number;
}

export type DeliveryZoneConfigStatus = "CONFIGURED" | "NEEDS_CONFIGURATION";
export type DeliveryZoneSource = "admin" | "legacy_migration" | "seed";

export interface DeliveryZone {
  zoneId: string;
  merchantId: string;
  name: string;
  city: string;
  isActive: boolean;
  priority: number;
  geoFence: GeoFence | null;
  serviceablePincodes: string[];
  configurationStatus: DeliveryZoneConfigStatus;
  source: DeliveryZoneSource;
  migrationNotes?: string[];
  createdAt: FirebaseTimestamp;
  createdBy: string;
  updatedAt: FirebaseTimestamp;
  updatedBy: string;
}

export interface BillingInfo {
  address: string;
  addresses?: DeliveryAddress[];
  city: string;
  state: string;
  pincode: string;
  gstNumber?: string;
}

// --- Storefront (PUBLIC READ) ---

export interface Storefront {
  merchantId: string;
  ownerUid: string;
  name: string;
  slug: string;
  city: string;
  isOnline: boolean;
  brandColor: string | null;
  ogImageUrl: string | null;
  onboardingStatus: OnboardingStatus;
  cuisine?: string | null;
  openingHours?: string | null;
  priceForTwo?: number | null;
  promoBanner?: string | null;

  // Module 13: Storefront is the public source of truth for ratings
  averageRating?: number;
  reviewCount?: number;

  // Version 2: Flexible Layout Config
  layoutConfig?: {
    showHeroBanner?: boolean;
    showSearch?: boolean;
    showCouponSlot?: boolean;
    showFeaturedSection?: boolean;
    showCategories?: boolean;
    showMenu?: boolean;
    showReviews?: boolean;
  };

  updatedAt: FirebaseTimestamp;
}

// --- Marketing (Version 2) ---

export type BannerType = "hero" | "promotional" | "festival" | "offer" | "featured_product";
export type BannerLinkType = "none" | "product" | "category" | "coupon";

export interface Banner {
  merchantId: string;
  title: string;
  subtitle?: string | null;
  imageUrl: string;
  bannerType: BannerType;
  ctaLabel?: string | null;
  linkType: BannerLinkType;
  linkTarget?: string | null; // ID of the product/category/coupon
  isActive: boolean;
  startDate: FirebaseTimestamp;
  endDate: FirebaseTimestamp;
  priority: number;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
}

export interface Campaign {
  merchantId: string;
  name: string;
  description?: string | null;
  startDate: FirebaseTimestamp;
  endDate: FirebaseTimestamp;
  status: "scheduled" | "active" | "completed" | "cancelled";
  isActive: boolean;
  bannerIds?: string[];
  couponIds?: string[];
  featuredSectionIds?: string[];
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
}

export type FeaturedSectionType = "best_seller" | "trending" | "todays_special" | "chefs_recommendation" | "custom";

export interface FeaturedSectionDoc {
  merchantId: string;
  name: string;
  sectionType: FeaturedSectionType;
  itemIds: string[]; // Strict references to MenuItem IDs only
  isActive: boolean;
  priority: number;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
}

// --- Menu Item ---

export interface MenuItem {
  name: string;
  description: string;
  ourPrice: number;
  baseCost: number;
  hotelProfit: number;
  isAvailable: boolean;
  aggregatorPrice: number | null;
  category: string;
  imageUrl: string;
  veg: boolean;
  sortOrder: number;
  // Stage 5 (Trendsetter Edition) — strictly optional zero-hardcode metadata
  measureUnit?: string | null;
  packingZone?: PackingZone | null;
  tasteProfile?: TasteProfile | null;
  purityNote?: string | null;
  freshBatchAt?: FirebaseTimestamp | null;
  freshBatchToggledAt?: FirebaseTimestamp | null;
}

// --- Order Item (embedded in Order) ---

export interface OrderItem {
  itemId: string;
  name: string;
  qty: number;
  ourPrice: number;
  aggregatorPrice: number | null;
  baseCost: number;
  hotelProfit: number;
  cookingNotes?: string | null;
}

// --- Delivery Address (embedded in Order & users/{uid}.addresses) ---

export interface DeliveryAddress {
  id?: string;
  label?: string;
  flat: string;
  street: string;
  city: string;
  pincode: string;
  landmark?: string;
  lat?: number | null;
  lng?: number | null;
  isDefault?: boolean;
  updatedAtMs?: number;
}

// --- Order ---

export interface Order {
  userId: string;
  merchantId: string;
  riderId: string | null;
  items: OrderItem[];
  status: OrderStatus;
  deliveryAddress: DeliveryAddress;
  subTotal: number;
  deliveryFee: number;
  hotelShare: number;
  riderShare: number;
  grandTotal: number;
  razorpayOrderId: string | null;
  paymentId: string | null;
  couponCode?: string | null;
  discountPercent?: number;
  deliveryPinHash?: string;
  failedPinAttempts?: number;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
  paidAt?: FirebaseTimestamp;
  acceptedAt?: FirebaseTimestamp;
  readyAt?: FirebaseTimestamp;
  assignedAt?: FirebaseTimestamp;
  priorityTier?: OrderPriorityTier;
  priorityUpdatedAt?: FirebaseTimestamp;
  priorityUpdatedBy?: string;
  priorityReason?: string | null;
  assignmentSource?: "SELF_CLAIM" | "MANUAL_ASSIGN" | "MANUAL_REASSIGN" | "HANDOFF";
  dispatchGroupId?: string | null;
  custodyState?: OrderCustodyState | null;
  pickupConfirmedAt?: FirebaseTimestamp | null;
  pickupConfirmedBy?: string | null;
  handoff?: OrderHandoff | null;
  assignmentVersion?: number;
  deliveredAt?: FirebaseTimestamp;
  updatedBy?: string;
  customerName?: string | null;
  hasCustomerPhone?: boolean;
  orderNotes?: string | null;
  assignedChefId?: string | null;
  assignedChefName?: string | null;
  assignedChefAt?: FirebaseTimestamp | null;
  hasBeenReviewed?: boolean;
  // FIX-002: Delivery proof persistence
  deliveryProofUrl?: string | null;
  proofUploadedAt?: FirebaseTimestamp;
  // Module 3 — payment failure metadata
  paymentFailure?: PaymentFailure | null;
  fulfillmentEffects?: { paymentId: string; createdAt: number; notification: string; coupon: string; analytics: string; loyalty: string; merchantNotification: string };
  // F-003 — authoritative payment capture & refund integrity metadata
  capturedAmountPaise?: number | null;
  capturedCurrency?: string | null;
  capturedEvidenceSource?:
    | "payment_captured_webhook"
    | "provider_payment_lookup"
    | "webhook_payment_entity";
  lateCaptureOnTerminalStatusAt?: FirebaseTimestamp | null;
  lateCaptureReconciliationRequired?: boolean;
  refundAttempt?: OrderRefundAttempt | null;
}

export type RefundProviderStatus =
  | "initiating"
  | "pending"
  | "processed"
  | "failed"
  | "ambiguous"
  | "reconciliation_required"
  | "rejected";

export type RefundProviderCoverage = "full" | "partial" | "mismatch" | "unknown";

export interface OrderRefundAttempt {
  idempotencyKey: string;
  paymentId: string;
  requestPayload: {
    speed: "normal";
    notes: {
      orderId: string;
      initiatedBy: string;
    };
  };
  providerStatus: RefundProviderStatus;
  razorpayRefundId: string | null;
  providerAmountPaise?: number | null;
  providerCurrency?: string | null;
  providerCoverage?: RefundProviderCoverage | null;
  lease: { id: string; expiresAt: number } | null;
  lastError?: string | null;
  lastErrorCode?: string | null;
  initiatedBy: string;
  initiatedAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
}

export interface PaymentFailure {
  paymentId?: string;
  providerCreatedAt?: number;
  errorCode: string | null;
  errorDescription: string | null;
  failedAt: FirebaseTimestamp;
}

// --- User ---

export interface User {
  theme: "light" | "dark";
  language: string;
  name: string;
  address: string;
  addresses?: DeliveryAddress[];
  phone: string;
  isBanned?: boolean;
  bannedReason?: string | null;
  bannedAt?: FirebaseTimestamp | null;
}

// --- Module 13: Reviews ---
export type ReviewStatus = "PENDING" | "APPROVED" | "REJECTED";

export interface Review {
  orderId: string;
  merchantId: string;
  userId: string;
  userName?: string | null;
  rating: number;
  comment: string | null;
  status: ReviewStatus;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
  moderatedBy?: string | null;
  moderationReason?: string | null;
}

// --- Module 6: Admin Collections ---

export interface RoleAssignment {
  role: UserRole;
  grantedBy: string;
  grantedAt: FirebaseTimestamp;
  revokedAt?: FirebaseTimestamp;
}

export interface AuditLog {
  actorUid: string;
  action: string;
  targetPath: string;
  beforeState: Record<string, unknown> | null;
  afterState: Record<string, unknown> | null;
  timestamp: FirebaseTimestamp;
}

export interface PlatformMetrics {
  totalOrders: number;
  totalGMV: number;
  activeMerchants: number;
  activeRiders: number;
  aggregatorSavingsTotal?: number;
  avgOrderValue?: number;
}

export interface SupportTicket {
  merchantId: string;
  subject: string;
  status: "open" | "in_progress" | "resolved" | "closed";
  priority: "low" | "medium" | "high" | "critical";
  createdAt: FirebaseTimestamp;
}

// --- Module 9: Security ---

export interface IdempotencyRecord {
  operation?: string;
  fingerprint?: string;
  key: string;
  uid: string;
  result: unknown | null;
  status: "processing" | "completed";
  createdAt: FirebaseTimestamp;
  ttl: FirebaseTimestamp;
}

export interface FraudSignal {
  uid: string;
  signal: string;
  details: Record<string, unknown>;
  timestamp: FirebaseTimestamp;
}

// --- Module 12 + Module 18: Notifications ---

export interface NotificationTemplate {
  channel: "whatsapp" | "sms" | "push" | "in_app";
  subjectOrTitle: string;
  bodyTemplate: string;
  updatedAt: FirebaseTimestamp;
}

export interface NotificationPreference {
  orderUpdates: boolean;
  paymentAlerts: boolean;
  offers: boolean;
  marketing: boolean;
}

export interface NotificationItem {
  title: string;
  body: string;
  read: boolean;
  type: string;
  link: string;
  metadata?: Record<string, unknown> | null;
  createdAt: FirebaseTimestamp;
}

// --- Module 13: Analytics ---

export interface MerchantDailyStats {
  merchantId: string;
  date: string;
  orderCount: number;
  grossRevenue: number;
  hotelShareTotal: number;
  riderShareTotal: number;
  avgOrderValue: number;
  cancelledCount: number;
}

// --- Module 14: Coupons & Loyalty ---

export type CouponScope = "global" | "product" | "category" | "combo" | "first_order" | "returning_customer" | "time_window";

export interface Coupon {
  merchantId: string | null;
  discountPercent: number;
  maxUsesTotal: number;
  maxUsesPerUser: number;
  usesCount: number;
  expiresAt: FirebaseTimestamp;
  isActive: boolean;
  
  // Version 2 Smart Coupon Extensions
  scope?: CouponScope;
  targetProductIds?: string[];
  targetCategories?: string[];
  comboProductIds?: string[];
  timeWindowStart?: string | null; // e.g. "14:00"
  timeWindowEnd?: string | null;   // e.g. "18:00"

  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
}

export interface CouponRedemption {
  userId: string;
  couponCode: string;
  redeemedCount: number;
  lastRedeemedAt: FirebaseTimestamp;
}

export interface LoyaltyAccount {
  userId: string;
  pointsBalance: number;
  lifetimePoints: number;
  updatedAt: FirebaseTimestamp;
}

export interface PlatformMarketingConfig {
  bannersEnabled: boolean;
  campaignsEnabled: boolean;
  featuredEnabled: boolean;
  couponsEnabled: boolean;
  updatedAt: FirebaseTimestamp;
  updatedBy: string;
}

// --- Phase 1 Batch 1: Rider Presence & Dispatch Config ---

export type RiderAvailabilityStatus = "ONLINE" | "OFFLINE";

export type RiderPresenceState =
  | "ONLINE"
  | "OFFLINE"
  | "STALE"
  | "RECONNECTING"
  | "OFFLINE_WITH_ACTIVE_ORDERS";

export type OrderPriorityTier = "NORMAL" | "HIGH" | "URGENT";

export interface DispatchPriorityWeights {
  NORMAL: number;
  HIGH: number;
  URGENT: number;
  readyWaitPointsPerMin: number;
  prepDelayPointsPerMin: number;
  prepDelayWarnMin: number;
  readyWaitWarnMin: number;
  readyWaitCritMin: number;
  maxWaitCapMin: number;
}

export interface DispatchGlobalConfig {
  heartbeatIntervalSeconds: number;
  offlineThresholdSeconds: number;
  staleThresholdSeconds: number;
  maxActiveOrders?: number;
  priorityWeights?: Partial<DispatchPriorityWeights>;
  updatedAt?: FirebaseTimestamp;
  updatedBy?: string;
}

export interface DispatchMerchantConfig {
  maxActiveOrders?: number;
  priorityWeights?: Partial<DispatchPriorityWeights>;
  updatedAt?: FirebaseTimestamp;
  updatedBy?: string;
}

export interface RiderState {
  riderUid: string;
  primaryMerchantId: string;
  dispatchGroupId: string | null;
  availabilityStatus: RiderAvailabilityStatus;
  lastHeartbeatAt: FirebaseTimestamp | null;
  lastOnlineAt?: FirebaseTimestamp | null;
  lastOfflineAt?: FirebaseTimestamp | null;
  activeOrderIds?: string[];
  activeOrderCount?: number;
  deliverFirstOrderId?: string | null;
  maxActiveOrdersOverride?: number | null;
  capacitySeededAt?: FirebaseTimestamp | null;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
  updatedBy: string;
}

// --- Phase 1 Batch 3: Physical Custody, Handoff, Dispatch Groups & Outbox ---

export type OrderCustodyState =
  | "ASSIGNED_AT_SHOP"
  | "PICKED_UP_IN_TRANSIT"
  | "HANDOFF_PENDING";

export interface OrderHandoff {
  status: "PENDING" | "CONFIRMED" | "CANCELLED" | "EXPIRED";
  fromRiderId: string;
  toRiderId: string;
  initiatedBy: string;
  reason: string;
  handoffCodeHash: string;
  failedAttempts?: number;
  initiatedAt: FirebaseTimestamp;
  expiresAt: FirebaseTimestamp;
  confirmedAt?: FirebaseTimestamp;
  confirmedBy?: string;
  custodyVerifiedReason?: string;
  cancelledAt?: FirebaseTimestamp;
  cancelledBy?: string;
}

export interface DispatchGroup {
  groupId: string;
  name: string;
  merchantIds: string[];
  isActive: boolean;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
  updatedBy: string;
}

export interface DispatchEvent {
  eventId: string;
  orderId: string | null;
  merchantId: string | null;
  eventType: string;
  actorUid: string;
  actorRole: string;
  fromRiderId?: string | null;
  toRiderId?: string | null;
  reason?: string | null;
  crossZoneOverride?: boolean;
  metadata?: Record<string, unknown> | null;
  createdAt: FirebaseTimestamp;
}

export interface DispatchOutboxRecord {
  eventId: string;
  type: "notification" | "alert_lock_resolution";
  status: "pending" | "sent" | "dead_letter";
  attempts: number;
  notificationPayload: {
    userId: string;
    type: string;
    title: string;
    body: string;
    link: string;
    metadata?: Record<string, unknown>;
    docId?: string;
  } | null;
  notificationDocId?: string | null;
  alertResolutionPayload?: {
    orderId: string;
    actorUid: string;
    prefixes: Array<"ready_unclaimed" | "rider_offline" | "handoff_stuck">;
    reason: string;
  } | null;
  leaseId?: string | null;
  leaseVersion?: number;
  processingUntil?: FirebaseTimestamp | null;
  lastError?: string | null;
  nextRetryAt?: FirebaseTimestamp | null;
  sentAt?: FirebaseTimestamp | null;
  deadLetteredAt?: FirebaseTimestamp | null;
  createdAt: FirebaseTimestamp;
  updatedAt: FirebaseTimestamp;
}

// --- Utility Types ---

export type FirebaseTimestamp = ReturnType<typeof import("firebase-admin/firestore").Timestamp.now>;
