## Current GitHub Status
- Latest verified deployed commit: `767959f8be5881610540bd85ec3e0b1778e70bce` (Batches 1–5; Batch 6 edits implemented locally pending push & Vercel verification)
- Branch: `main`

## Implemented & Verified (Static/Unit Checks)
- **Batches 1–6 Engineering Fixes:** Addressed core findings FND-001 through FND-030 per their batch plans (Batch 1 auth/lockouts, Batch 2 storage/Firestore rules & cron hardening, Batch 3 checkout/driver/tracking/reviews/Razorpay webhook, Batch 4 storefront/UI/maintenance/order summary, Batch 5 RBAC/broadcasts/AI scoping/refund safety, Batch 6 `@theme` tokens, settings notice, honest stub states, docs).
- **Automated Verification (`npm test` / `tsc` / `eslint`):**
  - `npx tsc --noEmit`: PASS
  - `npx eslint .`: PASS
  - `npm test`: 35/35 PASS
- **Latest Verified Vercel Production Deployment:** Batch 5 (`767959f`, https://gangaram-dairy-3hxmkenvx-sita-ram1.vercel.app) — Ready/Production. Batch 6 Vercel verification runs after push.
- Customer Authentication (Phone OTP)
- Restaurant Discovery & Menu Search (Server-side)
- Cart & Idempotent Checkout Flow
- Razorpay Payment Integration (Frontend & Webhooks)
- Server-Authoritative Pricing & Coupon Validation
- Order Lifecycle (paid -> preparing -> ready -> out_for_delivery -> delivered)
- Kitchen Dashboard (Kanban, Availability Toggles)
- Driver App (Available Jobs, Secure PIN Delivery)
- Multi-Role RBAC (Boolean Claims)
- Super Admin Dashboard (Roles, Merchants, Orders, Audit Logs)
- Merchant Onboarding Lifecycle (Draft -> Approval)
- Scalability Layer (Query bounds, Lock-free Rate Limits, Caching)
- SEO & Discovery (Dynamic OpenGraph, XML Sitemaps)
- Notification System (Webhooks, Preferences, Dispatcher)
- Reviews & Ratings (Idempotent submission, Admin moderation)
- AI Module (Heuristic merchant-scoped recommendations active; LLM recommendations & AI Support Chat intentionally disabled)

## Disabled or Deferred Capabilities
- **Automated GCS Backups & Restore:** Disabled / not configured (endpoints return HTTP `503` without mutating state).
- **AI Support Chat:** Disabled / not configured (endpoint returns HTTP `503`).
- **LLM Recommendations:** Disabled / not configured (`HeuristicRecommendationEngine` remains active and explicitly labeled).
- **Hotel General Settings (`/hotel/settings`):** Honest Coming Soon state linking to active `/hotel/branch` management.
- **Async Razorpay Refund Settlement:** Automatic `refund.processed` / `refund.failed` webhook handling is not yet implemented; dedicated `refund_pending` `OrderStatus` is not implemented.

## Still Pending & External Dependencies
- Live end-to-end browser and real user-journey verification (pending after Batch 6)
- Firebase Firestore rules deployment (`firestore.rules` deployment pending)
- Firebase Storage rules deployment (`firebase/storage.rules` deployment pending)
- Custom domain and production external keys (Razorpay Live, WhatsApp, SMS, VAPID)
- Evaluate external queue for >500 user global broadcasts at scale
- Evaluate strict coupon reservation architecture under massive concurrent load

## Production Status
Batches 1–6 fixes are implemented in the repository and pass `tsc`, `eslint`, and Vitest (`35/35`). Live E2E user-journey verification and Firebase Firestore/Storage rules deployment remain pending before declaring full production readiness.

## Phase 1 Rider Dispatch — Design Clarifications & Batch 1 Status

### Batch 1 Implemented Scope (Local Branch Only)
- **Firestore Schema Foundation:** Added `riderStates/{riderUid}`, `dispatchConfig/global` (`heartbeatIntervalSeconds: 60`, `offlineThresholdSeconds: 150`, `staleThresholdSeconds: 30`), and optional backward-compatible `merchants/{merchantId}.dispatchGroupId` (initial default `null`; no real dispatch groups created in Batch 1).
- **Presence & Heartbeat APIs:** Added server-authoritative `GET`/`POST /api/v1/driver/presence` and `POST /api/v1/driver/heartbeat` with Firebase Admin SDK writes, server timestamps, rider ownership, merchant/dispatch-group read scoping, idempotent heartbeat deduplication, and preservation of active deliveries when a rider goes offline.
- **Five-State Lifecycle & `/driver` UI:** Implemented deterministic `ONLINE`, `OFFLINE`, `STALE`, `RECONNECTING`, and `OFFLINE_WITH_ACTIVE_ORDERS` computation and the `/driver` Online/Offline control without modifying existing Available Jobs, My Deliveries, client self-claim transactions, or PIN delivery completion.
- **Security Rules:** Locked `riderStates/{riderUid}` (`allow write: if false`, reads limited to owner rider or `super_admin`) and `dispatchConfig/{configId}` (`allow read, write: if false`), while keeping `orders/{orderId}` rules untouched until Batch 2.

### Mandatory Design Clarifications (For Batches 2–5)
1. **Dispatch Group Refresh Pagination:** When a merchant changes dispatch groups, refreshing unassigned `ready` orders must use pagination or a resumable cursor rather than stopping after the first 100 records. Live merchant/dispatch-group eligibility checks on claim/assignment remain authoritative regardless of snapshot freshness.
2. **Backlog Detection (Max 50 Cap):** Backlog evaluations capped at 50 processed records must fetch up to `51` records (`limit(51)`), process at most the first `50`, and use the 51st record solely to detect `> 50` truncation so truncated results are never reported as exact totals.
3. **Mandatory Future Physical Handoff Test Cases (Batch 3):**
   - Rider B cannot receive additional work after a pending handoff reservation fills their capacity.
   - Failed or expired handoff releases Rider B's reserved slot exactly once.
   - Repeated handoff confirmation cannot release Rider A twice.
   - Repeated confirmation cannot reserve Rider B twice.
   - Force-cancel releases both reservations atomically.
4. **Kitchen Preparation Delay Baseline (Batch 4/5):** Future `KITCHEN_PREP_DELAY` evaluation must compute `kitchenPrepDuration = readyAt - acceptedAt` (where `acceptedAt` is the kitchen preparation acceptance/start timestamp). Do not substitute `paidAt` for `acceptedAt`; `paidAt` may be added later as a separate payment-to-ready metric if needed.
