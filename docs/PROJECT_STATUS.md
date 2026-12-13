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
