# Store operations API

Endpoints behind the dashboard pages that used to show "Not connected yet", plus their storefront
counterparts. Every path is under `/api/v1`. Responses use the usual envelope
`{ success, message?, data }`; lists return `data = { items, total, page, pageSize, totalPages, ... }`
and accept `?page=&limit=`. Dates in queries are ISO strings (`from`, `to`).

Permissions in brackets. `admin` has all of them; new ones can be given to custom roles on the Roles page:
`support:manage`, `promotions:manage`, `expenses:manage`, `reports:read`, `settings:manage`, `activity:read`.

## 1. Contact messages (Support page)

| Method | Path | Notes |
|---|---|---|
| POST | `/contact-messages` | Public (5/hour/IP). `{ name, email, phone?, subject, message, orderNumber? }` → `{ id, ticketNumber }`. Alerts staff. |
| GET | `/admin/contact-messages` | [support:manage] `?status=open,pending,resolved&priority=&source=&search=` → items + `counts` per status. Items carry `lastMessage`, `messageCount`. |
| GET | `/admin/contact-messages/:id` | Full thread in `messages[] { from: customer\|staff, text, byName, emailed, at }`. |
| POST | `/admin/contact-messages/:id/replies` | `{ message, status? (default "pending"), sendEmail? (default true) }` — emails the customer. |
| PATCH | `/admin/contact-messages/:id` | `{ status?, priority? }` |

## 2. Payments

| GET | `/admin/payments` | [payments:read] `?status=paid,unpaid,...&method=cod,online,mock&search=` (transaction id, gateway ref, order no., customer, phone). Items: `transactionId, gatewayTransactionId, method, provider, amount, refundedAmount, netAmount, status, paidAt, order{orderNumber,status}, customerName, phone`. |
|---|---|---|
| GET | `/admin/payments/summary` | `?from&to` (default 30 days) → `totals { collected, refunded, net, pending, failed, successRate, codToCollect }`, `byStatus`, `byMethod[]`, `daily[] {date, value}`. `successRate` counts online (gateway) payments only; it is `null` when there were none. |

When an order is cancelled, fails or comes back undelivered, its unpaid COD payment and any open online attempt become `failed` (reason "Order cancelled" etc.), so they no longer count as pending.

Gateway fees are not stored anywhere, so there is no `fee` field.

## 3. Invoices

| GET | `/admin/invoices` | [orders:read] One invoice per order. `?status=paid\|unpaid\|partial\|void&search=&from&to`. Items: `invoiceNumber (INV-<order>), orderId, customerName, phone, address, date, dueDate, status, lines[{name,qty,price,total}], subtotal, discount, shipping, grandTotal` + `summary` per status. |
|---|---|---|
| GET | `/admin/invoices/:id/pdf` | `:id` = order id, order number or invoice number. Downloads a PDF (`?download=false` to open inline). The PDF font is Latin-only: Bangla text and ৳ are dropped (amounts print as "BDT"). |

## 4–5, 11. Combos, offers, flash sales — applied automatically to cart/checkout prices

| Method | Path | Notes |
|---|---|---|
| GET/POST | `/admin/combos` | [promotions:manage] `{ name, items:[{product, variationId?, quantity}] (≥2), price, stock (null = unlimited), startsAt?, endsAt?, isActive, image?, description? }`. Items come back with `regularTotal, savings, stockLeft, available, state`. |
| GET/PATCH/DELETE | `/admin/combos/:id` | |
| GET | `/combos` | Public: combos on sale now. To buy one, add each item to the cart; the bundle price applies by itself. |
| GET/POST | `/admin/offers` | `{ title, type: percent\|flat\|bogo\|free_gift\|free_shipping, value, appliesTo: all\|products\|categories\|brands, products[], categories[], brands[], minOrderAmount, maxDiscountAmount?, buyQuantity/getQuantity (bogo), giftProduct/giftQuantity (free_gift), startsAt?, endsAt?, isActive, showBadge, badgeText? }`. List `?state=draft\|scheduled\|running\|expired&type=`. Items include `state`, `usageCount`, `totalDiscount`. |
| GET/PATCH/DELETE | `/admin/offers/:id` | |
| GET | `/offers/active` | Public. |
| GET/POST | `/admin/flash-sales` | `{ name, discountPercent, products[], startsAt, endsAt, stockCap (0 = no cap), banner?, isActive (false = draft) }`. List `?state=live\|scheduled\|ended\|draft`; items include `state, sold, revenue, orderCount`. |
| GET/PATCH/DELETE | `/admin/flash-sales/:id` | |
| GET | `/flash-sales/active` | Public; each product has `flashPrice`, sale has `remaining`. |

How pricing combines them (cart, checkout, place order):
1. Flash sale sets the unit price (% off the regular price, or off the variation's own price) while the sale's unit cap has room for the whole line.
2. Combos: every complete set of combo items in the cart is charged the combo price.
3. Offers: the single best discount offer (percent / flat / buy-x-get-y) applies to what's left; free-shipping and free-gift offers apply on top. A gift is added to the order as a ৳0 line (`isGift`), only if in stock.
4. Coupons work as before.

New fields on quotes/cart summary/orders: `couponDiscount`, `offerDiscount`, `comboDiscount`, `appliedOffers[]`, `appliedCombos[]`; `discount` is their total. The cart response also has `gifts[]`. Order items get `unitCost` (for profit) and `flashSale`.

When an order is cancelled, fails or comes back undelivered, the combo stock, flash-sale units / revenue and offer usage it took are given back.

**VAT** (Settings → Checkout & Tax): quotes, cart summary, `/shipping/calculate`, orders and invoices carry `vat { rate, included, amount }`. VAT is on the whole order (goods after discounts + delivery). With `pricesIncludeVat: true` the total does not change and `amount` is the VAT inside it; with `false` the amount is added to `grandTotal`. Each order keeps the rate it was placed with.

## 6. Pre-orders

| Method | Path | Notes |
|---|---|---|
| GET/POST | `/admin/pre-order-products` | [catalog:manage or orders:manage] `{ product, variationId?, price, deposit, expectedDate?, limit (0 = unlimited), maxPerCustomer, isOpen, note? }`. Items: `booked`, `remaining`. |
| PATCH | `/admin/pre-order-products/:id` | |
| GET | `/admin/pre-orders` | [orders:read] `?status=awaiting_stock,ready,converted,cancelled&search=&preOrderProduct=` + `counts`. |
| PATCH | `/admin/pre-orders/:id/status` | [orders:manage] `{ status: awaiting_stock\|ready\|cancelled, note?, notifyCustomer? }`. Cancelling frees the booked units. |
| POST | `/admin/pre-orders/:id/convert` | `{ paymentMethod?, shippingMethod?, note? }` → `{ preOrder, order }`. Creates a real order at the pre-order price (stock must be in hand). Calling it twice returns the same order. |
| GET | `/pre-order-products` | Public list of open pre-orders. |
| POST | `/pre-orders` | Customer (signed in): `{ preOrderProductId, quantity, shippingAddress, shippingMethod, paymentMethod?, customerNote? }`. 409 when the limit is reached. |
| GET | `/pre-orders` | Customer's own pre-orders. |

The deposit is recorded for reference; collecting it online is not wired to a payment gateway.

## 7. Expenses

| GET/POST | `/admin/expenses` | [expenses:manage] `{ date, title, category: rent\|salary\|marketing\|packaging\|courier\|utilities\|payment_fees\|purchase\|other, amount, paymentMethod, reference?, note?, receipt? }`. List `?from&to&category=&search=` adds `totalAmount`. Upload the receipt with `POST /admin/uploads/content` (now open to expenses:manage) and send its `url` as `receipt`. |
|---|---|---|
| GET/PATCH/DELETE | `/admin/expenses/:id` | Deleting or replacing removes the old receipt file. |
| GET | `/admin/expenses/summary` | `?from&to` (default this month) → `total, operatingTotal, inventoryPurchases, previousPeriodTotal, changePercent, byCategory[], byMonth[], byPaymentMethod[]`. |

## 8–9. Reports

| GET | `/admin/reports/profit-loss` | [reports:read] `?from&to` → `statement { productSales, discounts, refunds, deliveryCollected, vatIncludedInPrices, totalRevenue, costOfGoodsSold, grossProfit, expenses[{category,label,amount}], totalExpenses, netProfit }`, `margins`, `monthly[]`, `costCoverage { unitsSold, unitsReturnedToStock, unitsWithoutCost }`. |
|---|---|---|
| GET | `/admin/reports/customers` | `?from&to&top=` → totals (new vs returning buyers, repeat rate...), `topBuyers[]`, `signupsByDay[]`. |
| GET | `/admin/reports/tax` | Sums the VAT saved on each order (orders placed before VAT was saved use the current rate, included-in-price only). `daily[] {taxableSales, vat, netSales}`. |
| GET | `/admin/reports/inventory-value` | Stock value at cost and at retail, by category, top products. |
| GET | `/admin/reports/:type/export?format=csv\|xlsx&from&to` | `type`: sales, products, customers, tax, inventory, profit-loss, expenses, payments. File download. |

Profit rules: cancelled, failed and returned (sent back) orders are left out; completed refunds are subtracted; VAT inside prices is taken out of revenue (VAT added on top was never in it); cost of goods uses the cost price saved on each order line (or the product's current cost price for older orders), skips orders whose stock was put back, and takes off returned items that were restocked. "purchase" expenses are shown separately, not as operating costs, because stock cost is already in cost of goods.

## 10. Abandoned carts

| GET | `/admin/abandoned-carts` | [customers:read] `?state=open\|reminded\|recovered\|lost&search=`. A cart counts once idle for `ABANDONED_CART_MINUTES` (default 60); lost after 7 days. Items: `customer, contact, phone, items[{name,qty,price}], value, lastActive, state, reminders, recovered{orderNumber,value}` + `counts`, `recoveredValue`. |
|---|---|---|
| POST | `/admin/abandoned-carts/:id/remind` | [orders:manage or promotions:manage] `{ message? }`. Emails the customer; once per 12 hours (429 otherwise). A reminded cart that is then bought shows as "recovered". |

## 12–13. Shipments & delivery charges

| GET | `/admin/shipments` | [orders:read] All shipments from our own records: `?status=&provider=&search=&from&to` → `orderNumber, customer, city, provider, trackingNumber, status, codAmount, lastEvent` + `counts`, `codInTransit`. |
|---|---|---|
| GET | `/admin/shipping/settings` | [settings:manage or orders:manage] Current zones and rules. |
| PUT | `/admin/shipping/settings` | [settings:manage] `{ zones?: [{ code, name?, description?, charge?, perKg?, estimatedDays?{min,max}, codAvailable?, isActive? }], districtOverrides?: [{ district, charge }], freeShippingThreshold?, includedWeightKg?, codChargePercent? }`. Zone codes are `inside_dhaka`, `outside_dhaka`, `express_dhaka`. |

Delivery charge = zone base (or the district override) + `perKg` × each started kg above `includedWeightKg` (product `weight` in kg) + COD charge (`codChargePercent` of the order value + the flat COD charge from Settings → Payments). Free when the order reaches `freeShippingThreshold` or a free-shipping offer applies. The order stores the breakdown in `shippingBreakdown`. Checkout and `/shipping/calculate` now also accept `paymentMethod` and `district` so the preview matches. `GET /shipping/methods` reflects the saved values.

## 14–15. Notifications, broadcasts, notification emails

| GET | `/admin/notifications` | [dashboard:access] `?kind=order\|stock\|review\|return\|payment\|support\|system&unreadOnly=true` → items with `read` (per staff member), `unreadCount`, `unreadByKind`. Created automatically for: new order, cancellation request, return request, failed payment, low/out of stock, contact message, new review, new pre-order, daily summary. |
|---|---|---|
| PATCH | `/admin/notifications/:id/read`, `/admin/notifications/read-all` | |
| GET/POST | `/admin/broadcasts` | [promotions:manage] `{ title, message, link?, channel: email\|push, audience: all_customers\|newsletter\|recent_buyers\|no_orders }`. Push = in-app notification (sent at once, `opened` counted); email is sent in the background. `sms` returns 400 — no SMS provider is connected. |
| GET/POST | `/admin/notification-recipients` | [settings:manage] `{ email, name?, events[] }` — events: new_order, cancel_request, return_request, payment_failed, low_stock, contact_message, new_review, new_pre_order, daily_summary. |
| PATCH/DELETE | `/admin/notification-recipients/:id` | |
| GET | `/admin/email-templates`, `/admin/email-templates/:key` | Keys: order_placed, order_confirmed, order_shipped, order_delivered, order_cancelled, admin_new_order. Unedited templates come back with `isDefault: true`. Variables: `{{customer_name}} {{order_number}} {{order_total}} {{payment_method}} {{tracking_code}} {{admin_link}} {{store_name}}`. |
| PUT | `/admin/email-templates/:key` | `{ subject, body, isActive? }`. Once saved, customer emails for that event use it. |
| POST | `/admin/email-templates/:key/test` | `{ to?, subject?, body? }` — sends with sample data (to yourself by default; can test unsaved edits). |

## 16. Media library

`GET /admin/media?folder=&search=&type=image/` [content:manage or catalog:manage]. Folders: products, banners, categories, brands, blog, footer, returns (or the raw categories product, banner, content, footer, return). Items add `id` and `folder`; plus `counts` and `totalSize`. Width/height are not stored.

## 17. Pages & FAQ

| GET | `/admin/pages` | [content:manage] Built-in pages (about-us, contact-us, privacy-policy, terms, return-refund-policy, shipping-policy, faq) + any custom slug. |
|---|---|---|
| GET/PUT | `/admin/pages/:slug` | `{ title, body, metaTitle?, metaDescription?, isPublished }` |
| GET | `/pages/:slug` | Public, published pages only (404 until saved). |
| GET/POST | `/admin/faqs`, PATCH/DELETE `/admin/faqs/:id` | `{ question, answer, category?, displayOrder, isActive }` |
| GET | `/faqs` | Public, active ones, `?category=`. |

## 18. Settings

`GET /admin/settings` [settings:manage] returns every section with defaults filled in.
`PUT /admin/settings/:section` merges what you send into that section. Sections and fields:

- `general`: storeName, legalName, supportEmail, supportPhone, tradeLicenseNo, binNumber, address, logo, favicon, primaryColor, accentColor, currency, timezone, language (en|bn)
- `payments`: `gateways.{bkash|nagad|rocket|sslcommerz}.{enabled, sandbox, credentials{...}}`, `cod.{enabled, maxOrderValue, extraCharge}`
- `checkout`: minOrderAmount, orderNumberPrefix, autoCancelUnpaidHours, returnWindowDays, allowGuestCheckout, requirePhoneOtpForCod, allowCancellationRequests, `vat.{enabled, rate, pricesIncludeVat}`
- `notifications`: `email.{fromName, fromEmail, smtpHost, smtpPort, smtpUser, smtpPassword}`, `sms.{provider, senderId, apiKey}`, `customerEvents{order_confirmed: true, ...}`, `staff.{newOrderAlertEmail, lowStockAlerts, dailySummary}`
- `seo`: homeTitle, metaDescription, keywords, shareImage, allowIndexing, autoSitemap, `social.{facebook, instagram, youtube, tiktok}`
- `integrations`: ga4Id, gtmId, facebookPixelId, facebookCapiToken, messengerPageId, whatsappNumber, cloudinaryOptimisation
- `maintenance`: enabled, message

Secrets (gateway credentials, smtpPassword, sms.apiKey, facebookCapiToken) are encrypted in the database and come back masked as `••••••••1234`. Sending the masked value back keeps the saved secret; `""` clears it.

Used by the backend today: minOrderAmount, allowCancellationRequests, VAT (tax report), COD on/off + max value + extra charge, customer email on/off per event, new-order alert email, low-stock alerts, daily summary. `GET /settings/public` gives the storefront the non-secret parts (store info, SEO, tracking ids, maintenance mode, VAT, enabled payment methods).

Stored but not acted on yet (they need work elsewhere): gateway credentials (no real gateway integration), SMTP (mail goes through Resend), SMS provider, guest checkout, phone OTP for COD, order number prefix / auto-cancel hours / return window (still read from `.env`).

## 19. Activity log

`GET /admin/activity-logs` [activity:read] `?area=orders,catalog,...&actor=<userId>&search=&from&to` → items `{ actorName, actorRole, action, area, target, path, ip, createdAt, meta }` + `areas` counts.
Every successful create/update/delete by a staff member is recorded automatically, plus staff sign-ins. Customer actions are not logged. Entries are kept for one year.

## 20. My profile

| PATCH | `/auth/me` | `{ fullName?, phone?, avatar?, email?, currentPassword? }` — changing email needs the current password and sends a new verification email. |
|---|---|---|
| POST | `/auth/change-password` | `{ currentPassword, newPassword, signOutOtherSessions? (default true) }` |
| GET | `/auth/sessions` | `[{ id, device ("Chrome on Windows"), ipAddress, lastUsedAt, createdAt, current }]`. `current` needs the refresh cookie (send requests with credentials). |
| DELETE | `/auth/sessions/:id` | Signs that device out. |
