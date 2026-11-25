# Order Management — Implementation Notes

Interactive API reference: **`GET /api/v1/docs`** (Swagger UI) · raw spec: **`GET /api/v1/docs/openapi.json`**.
To use Postman, import the `openapi.json` URL directly (Postman → Import → Link).

## 1. Audit of the existing backend (before this work)

| Area | Found | Reused / changed |
|---|---|---|
| Auth (`requireAuth`, `requireRole`, `optionalAuth`) | ✅ JWT bearer | Reused as-is |
| User model | ✅ roles `user`, `admin` only; no phone/address | Added `manager` role (additive) |
| Product model | ✅ simple + variable products, per-variation stock, sale price | Reused for pricing + stock |
| Inventory (`adjustStock`, `InventoryHistory`) | ✅ atomic conditional `$inc` | Extended with `reserveStock` / `releaseStock`; history gains `orderId`, `variationId`, type `cancellation` |
| Uploads (multer + `MediaAsset`) | ✅ banner/footer/product | Added `return` category |
| Mailer | ✅ dev console mailer | Added `sendNotificationEmail` |
| **Cart** | ❌ none (the brief assumed one existed) | Built a minimal Cart module |
| **Coupon** | ❌ none | Built Coupon model + admin CRUD |
| **Order / Payment / Shipping / Returns / Refunds / Notifications** | ❌ none | Built (below) |

No existing endpoint or collection was duplicated or changed in behaviour. All 75 pre-existing tests still pass.

## 2. What was added

**Collections:** `orders`, `orderstatushistories`, `payments`, `paymenttransactions`, `shipments` (tracking history embedded as `events`), `orderreturns`, `refunds`, `carts`, `coupons`, `notifications`, `counters`.

**Endpoints** (all under `/api/v1`, full detail in Swagger):

- **Cart** — `GET/DELETE /cart`, `POST /cart/items`, `PATCH/DELETE /cart/items/:itemId`, `POST /coupons/validate`
- **Customer orders** — `POST /orders/checkout` (preview), `POST /orders` (from cart), `POST /orders/buy-now`, `GET /orders/my-orders`, `GET /orders/my-orders/summary`, `GET /orders/:id`, `GET /orders/number/:orderNumber`, `GET /orders/track/:orderNumber`, `GET /orders/:id/status-history`, `GET /orders/:id/invoice[?format=html]`, `GET /orders/:id/summary`, `PATCH /orders/:id/cancel`, `POST /orders/:id/cancel-request`, `POST /orders/:id/reorder`, `POST /orders/:id/return`
- **Customer returns** — `POST /returns/images`, `GET /returns/my-returns`, `GET /returns/:id`, `PATCH /returns/:id/cancel`, `POST /returns/:id/refund-request`
- **Payments** — `POST /payments/initialize`, `POST /payments/verify`, `POST|GET /payments/callback/:provider/:kind`, `GET /payments/:orderId`, `GET /payments/:orderId/status`, `GET /payments/:orderId/transactions`
- **Shipping** — `GET /shipping/methods`, `POST /shipping/calculate`
- **Notifications** — `GET /notifications`, `PATCH /notifications/:id/read`, `PATCH /notifications/read-all`
- **Admin orders** — list/search/filter/sort/paginate, analytics, cancellation requests, details (by id or number), confirm, status, info update, shipping update, courier, tracking, shipment events, Steadfast sync, cancel, review cancellation, notes, expire unpaid
- **Admin returns / refunds / coupons** — `/admin/returns`, `/admin/refunds`, `/admin/coupons`

## 3. Key design decisions

- **Server-side pricing only.** Unknown body fields (e.g. `grandTotal`) are stripped by validation; totals come from product data, coupon rules and shipping config.
- **Stock is reserved at placement** for both COD and online orders, in the same transaction as the order, coupon usage, payment record and cart clear. The conditional `stockQuantity >= qty` update makes overselling impossible (tested with concurrent orders).
- **Stock is restored** on cancel/fail before shipment, on undelivered returns (RTO), and on `received` returns with `restock: true`.
- **Unpaid online orders** expire after `ONLINE_PAYMENT_TIMEOUT_MIN` (timer every 10 min, or `POST /admin/orders/expire-unpaid`), releasing their stock.
- **Status transitions** are a single whitelist (`src/config/order.config.ts`). Every change writes `orderstatushistories` with actor and role. `refunded` can only be reached through the refunds flow. Shipping requires an assigned courier. Online orders can't be confirmed until paid. Delivered COD orders are marked paid automatically.
- **Duplicates.** Send an `Idempotency-Key` header and retries return the original order. Identical payloads within 30s are also de-duplicated. Payment callbacks and refund completion use status-conditional updates, so replays are no-ops.
- **Payments are behind a gateway interface** (`src/services/payments/gateway.ts`). Only a **mock** gateway exists (HMAC-signed; refused in production). To add SSLCommerz/bKash/Nagad, implement the interface and register it. Order code doesn't change. In production with no gateway configured, checkout offers COD only.
- **Paid order cancelled → pending refund record created automatically.** Staff complete it via `/admin/refunds/:id/status`.
- **Roles:** `manager` can manage orders and returns. Only `admin` can issue refunds and manage coupons (`src/middlewares/permissions.ts`).
- **Transactions** are used when the server supports them (Atlas does). On a standalone `mongod`, order placement falls back to compensating rollback.

## 4. Steadfast Courier

Set `STEADFAST_API_KEY` and `STEADFAST_SECRET_KEY`, then `POST /admin/orders/:id/courier` with `{ "provider": "steadfast", "createConsignment": true }` books the parcel and stores the tracking code. `POST /admin/orders/:id/shipment/sync` pulls the latest status. **This adapter has not been run against the live Steadfast API.** Verify the endpoint paths, field names and status values in `src/services/couriers/steadfast.ts` against your merchant API docs before going live. Without keys, couriers are assigned manually with a tracking number.

## 5. Tests

`tests/orders.test.ts` (23 integration tests, real MongoDB test database) covers: successful placement, empty cart, invalid product, insufficient stock, variable products, invalid / expired / per-user-exhausted coupons, duplicate submission (with and without key), concurrent placement (6 buyers, stock 3 → exactly 3 orders), payment failure → retry → success, tampered signature, amount mismatch, callback replay, cancellation (direct + request/approve/reject), stock and coupon restoration, full admin lifecycle, COD collection, returns → restock → partial + full refund, role/ownership isolation, guest tracking, invoice, reorder, notifications, and the Swagger endpoints.

Run with `npm test`. On Windows, run it from PowerShell or cmd: Vitest fails to start from Git Bash's `/d/...` paths, an issue that predates this work.
