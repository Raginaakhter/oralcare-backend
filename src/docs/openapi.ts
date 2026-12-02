import { z, ZodType } from 'zod';
import * as S from '../schemas/order.schemas';
import * as C from '../schemas/content.schemas';
import { createBannerSchema, reorderSchema } from '../schemas/cms.schemas';
import * as R from '../schemas/staff.schemas';
import {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  RETURN_STATUSES,
  REFUND_STATUSES,
} from '../config/order.config';

/**
 * OpenAPI 3.1 spec for the order-management module.
 * Request bodies are generated from the same zod schemas used for validation.
 */

type Auth = 'none' | 'optional' | 'user' | 'orders:read' | 'orders:manage' | 'orders:delete' | 'returns:manage' | 'refunds:manage' | 'coupons:manage' | 'content:manage' | 'reviews:manage' | 'customers:read' | 'staff:manage' | 'catalog:manage';

interface Op {
  method: 'get' | 'post' | 'patch' | 'delete';
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: Auth;
  body?: ZodType;
  bodyExample?: unknown;
  multipart?: boolean;
  multipartSchema?: Record<string, unknown>;
  query?: ReadonlyArray<readonly [name: string, description: string, schema?: Record<string, unknown>]>;
  headers?: Array<[name: string, description: string]>;
  success?: { status?: number; description: string; example?: unknown };
  errors?: number[];
}

const jsonSchema = (s: ZodType): Record<string, unknown> => {
  const out = z.toJSONSchema(s, { io: 'input', unrepresentable: 'any' }) as Record<string, unknown>;
  delete out.$schema;
  return out;
};

const ERROR_TEXT: Record<number, string> = {
  400: 'Validation failed / invalid input / invalid coupon',
  401: 'Authentication required or token invalid/expired',
  403: 'Forbidden: insufficient privileges',
  404: 'Resource not found (or not owned by caller)',
  409: 'Conflict: illegal status transition, insufficient stock, already processed',
  429: 'Rate limit exceeded',
  502: 'Upstream (courier / payment gateway) error',
  503: 'Online payment not configured',
};

const AUTH_TEXT: Record<Auth, string> = {
  none: 'Public',
  optional: 'Optional Bearer token',
  user: 'Bearer token (any logged-in user)',
  'orders:read': 'Bearer token with permission orders:read (default: admin, manager, sales)',
  'orders:manage': 'Bearer token with permission orders:manage (default: admin, manager, sales)',
  'orders:delete': 'Bearer token with permission orders:delete (default: admin)',
  'returns:manage': 'Bearer token with permission returns:manage (default: admin, manager)',
  'refunds:manage': 'Bearer token with permission refunds:manage (default: admin)',
  'coupons:manage': 'Bearer token with permission coupons:manage (default: admin)',
  'content:manage': 'Bearer token with permission content:manage (default: admin)',
  'reviews:manage': 'Bearer token with permission reviews:manage (default: admin, manager)',
  'customers:read': 'Bearer token with permission customers:read (default: admin, manager, sales)',
  'staff:manage': 'Bearer token with permission staff:manage (admin only, cannot be delegated)',
  'catalog:manage': 'Bearer token with permission catalog:manage (default: admin)',
};

const enumList = (values: readonly string[]) => ({ type: 'string', description: `Comma-separated: ${values.join(', ')}` });
const pageQuery: Op['query'] = [
  ['page', 'Page number (default 1)', { type: 'integer', minimum: 1 }],
  ['limit', 'Page size (max 100)', { type: 'integer', minimum: 1, maximum: 100 }],
];

const address = {
  fullName: 'Rahim Uddin',
  phone: '01712345678',
  addressLine1: 'House 12, Road 5, Dhanmondi',
  city: 'Dhaka',
  country: 'Bangladesh',
};

const orderExample = {
  success: true,
  message: 'Order placed',
  duplicate: false,
  data: {
    _id: '674000000000000000000001',
    orderNumber: 'OC-261121-0001',
    status: 'pending',
    paymentMethod: 'cod',
    paymentStatus: 'unpaid',
    items: [{ productName: 'Soft Toothbrush', sku: 'TB-001', unitPrice: 8, quantity: 2, lineTotal: 16 }],
    subtotal: 16,
    discount: 1.6,
    shippingCharge: 60,
    grandTotal: 74.4,
    currency: 'BDT',
    coupon: { code: 'SAVE10', discountType: 'percentage', discountValue: 10, discountAmount: 1.6 },
    shippingMethod: { code: 'inside_dhaka', name: 'Inside Dhaka', charge: 60 },
    shippingAddress: address,
  },
};

const ops: Op[] = [
  // ---- Cart ----
  { method: 'get', path: '/cart', tag: 'Cart', summary: 'Get cart with live prices, stock issues and totals', auth: 'user' },
  { method: 'post', path: '/cart/items', tag: 'Cart', summary: 'Add item (merges with existing line)', auth: 'user', body: S.addCartItemSchema, success: { status: 201, description: 'Added' }, errors: [400, 404, 409] },
  { method: 'patch', path: '/cart/items/{itemId}', tag: 'Cart', summary: 'Change quantity', auth: 'user', body: S.updateCartItemSchema, errors: [400, 404, 409] },
  { method: 'delete', path: '/cart/items/{itemId}', tag: 'Cart', summary: 'Remove item', auth: 'user', errors: [404] },
  { method: 'delete', path: '/cart', tag: 'Cart', summary: 'Clear cart', auth: 'user' },
  { method: 'post', path: '/coupons/validate', tag: 'Cart', summary: 'Validate a coupon against the cart or given items', auth: 'user', body: S.validateCouponSchema, errors: [400] },

  // ---- Customer orders ----
  { method: 'post', path: '/orders/checkout', tag: 'Orders', summary: 'Checkout preview: totals, issues, shipping & payment options (no writes)', auth: 'user', body: S.checkoutSchema, bodyExample: { source: 'cart', couponCode: 'SAVE10', shippingMethod: 'inside_dhaka' } },
  {
    method: 'post', path: '/orders', tag: 'Orders', summary: 'Place order from cart', auth: 'user',
    description: 'Prices, discount and shipping are computed server-side. Stock is reserved atomically in a transaction and the cart is cleared. Send an `Idempotency-Key` header to make retries safe; identical submissions within 30s are also de-duplicated. A duplicate returns 200 with `duplicate: true` and the original order.',
    headers: [['Idempotency-Key', 'Optional, 8-100 chars. Reuse on retry.']],
    body: S.placeOrderSchema,
    bodyExample: { shippingAddress: address, shippingMethod: 'inside_dhaka', paymentMethod: 'cod', couponCode: 'SAVE10' },
    success: { status: 201, description: 'Order placed (200 when duplicate)', example: orderExample },
    errors: [400, 409, 429],
  },
  {
    method: 'post', path: '/orders/buy-now', tag: 'Orders', summary: 'Buy now / direct order (bypasses cart)', auth: 'user',
    headers: [['Idempotency-Key', 'Optional, 8-100 chars.']], body: S.buyNowSchema,
    bodyExample: { productId: '674000000000000000000010', quantity: 1, shippingAddress: address, shippingMethod: 'outside_dhaka', paymentMethod: 'online' },
    success: { status: 201, description: 'Order placed', example: orderExample }, errors: [400, 409, 429],
  },
  { method: 'get', path: '/orders/my-orders', tag: 'Orders', summary: "Logged-in customer's orders", auth: 'user', query: [['status', 'Filter', enumList(ORDER_STATUSES)], ...pageQuery!] },
  { method: 'get', path: '/orders/my-orders/summary', tag: 'Orders', summary: 'Customer order stats (counts by status, total spent)', auth: 'user' },
  { method: 'get', path: '/orders/number/{orderNumber}', tag: 'Orders', summary: 'Own order by order number', auth: 'user', errors: [404] },
  { method: 'get', path: '/orders/track/{orderNumber}', tag: 'Orders', summary: 'Track order', description: 'Owner/staff: send a Bearer token. Guests: pass the shipping `phone` — otherwise 404.', auth: 'optional', query: [['phone', 'Shipping phone (required without auth)']], errors: [404] },
  { method: 'get', path: '/orders/{id}', tag: 'Orders', summary: 'Own order details', auth: 'user', errors: [400, 404] },
  { method: 'get', path: '/orders/{id}/status-history', tag: 'Orders', summary: 'Customer-visible status timeline', auth: 'user', errors: [404] },
  { method: 'get', path: '/orders/{id}/invoice', tag: 'Orders', summary: 'Invoice (JSON, or printable HTML with ?format=html)', auth: 'user', query: [['format', '"html" for printable invoice']], errors: [404] },
  { method: 'get', path: '/orders/{id}/summary', tag: 'Orders', summary: 'Compact order summary', auth: 'user', errors: [404] },
  { method: 'patch', path: '/orders/{id}/cancel', tag: 'Orders', summary: 'Cancel order (pending/confirmed only)', description: 'Restores stock and coupon usage. Paid online orders get a pending refund record.', auth: 'user', body: S.cancelOrderSchema, errors: [404, 409] },
  { method: 'post', path: '/orders/{id}/cancel-request', tag: 'Orders', summary: 'Request cancellation (processing/packed)', auth: 'user', body: S.cancelOrderSchema, success: { status: 201, description: 'Submitted' }, errors: [404, 409] },
  { method: 'post', path: '/orders/{id}/reorder', tag: 'Orders', summary: 'Add a previous order\'s available items to cart', auth: 'user', errors: [404] },
  { method: 'post', path: '/orders/{id}/return', tag: 'Returns', summary: 'Submit return request (delivered orders, within return window)', auth: 'user', body: S.createReturnSchema, success: { status: 201, description: 'Return requested' }, errors: [400, 404, 409] },

  // ---- Customer returns ----
  { method: 'post', path: '/returns/images', tag: 'Returns', summary: 'Upload a return image (multipart field "file", max 5MB)', auth: 'user', multipart: true, success: { status: 201, description: 'Returns { id, url } — pass url in images[]' }, errors: [400] },
  { method: 'get', path: '/returns/my-returns', tag: 'Returns', summary: "Customer's returns", auth: 'user', query: pageQuery },
  { method: 'get', path: '/returns/{id}', tag: 'Returns', summary: 'Return status / details', auth: 'user', errors: [404] },
  { method: 'patch', path: '/returns/{id}/cancel', tag: 'Returns', summary: 'Cancel a return awaiting review', auth: 'user', errors: [409] },
  { method: 'post', path: '/returns/{id}/refund-request', tag: 'Returns', summary: 'Request refund (with preferred method)', auth: 'user', body: S.refundRequestSchema, errors: [404] },

  // ---- Payments ----
  { method: 'post', path: '/payments/initialize', tag: 'Payments', summary: 'Start online payment; returns gateway redirectUrl', description: 'Idempotent: an open attempt from the last 30 min is reused.', auth: 'user', body: S.initializePaymentSchema, success: { status: 201, description: 'Initialised (200 if reused)' }, errors: [404, 409, 503] },
  { method: 'post', path: '/payments/verify', tag: 'Payments', summary: 'Verify gateway redirect payload', auth: 'user', body: S.verifyPaymentSchema, errors: [400, 404] },
  { method: 'post', path: '/payments/callback/{provider}/{kind}', tag: 'Payments', summary: 'Gateway callback (kind: success | failure | cancel | ipn)', description: 'Authenticated by gateway signature/validation, not JWT. Replays are no-ops (`already_processed`).', auth: 'none', errors: [400, 404] },
  { method: 'get', path: '/payments/mock/checkout/{transactionId}', tag: 'Payments', summary: 'DEV ONLY: mock hosted page returning signed success/failure payloads', auth: 'none' },
  { method: 'get', path: '/payments/{orderId}', tag: 'Payments', summary: 'Payment details (attempts, refunds, amounts)', auth: 'user', errors: [404] },
  { method: 'get', path: '/payments/{orderId}/status', tag: 'Payments', summary: 'Payment status', auth: 'user', errors: [404] },
  { method: 'get', path: '/payments/{orderId}/transactions', tag: 'Payments', summary: 'Payment transaction history', auth: 'user', errors: [404] },

  // ---- Shipping ----
  { method: 'get', path: '/shipping/methods', tag: 'Shipping', summary: 'Available shipping methods', auth: 'none' },
  { method: 'post', path: '/shipping/calculate', tag: 'Shipping', summary: 'Calculate shipping charge for cart or items', auth: 'user', body: S.calculateShippingSchema, errors: [400] },

  // ---- Notifications ----
  { method: 'get', path: '/notifications', tag: 'Notifications', summary: 'My notifications (+ unreadCount)', auth: 'user', query: [['unreadOnly', 'true to only list unread'], ...pageQuery!] },
  { method: 'patch', path: '/notifications/read-all', tag: 'Notifications', summary: 'Mark all as read', auth: 'user' },
  { method: 'patch', path: '/notifications/{id}/read', tag: 'Notifications', summary: 'Mark one as read', auth: 'user', errors: [404] },

  // ---- Admin orders ----
  {
    method: 'get', path: '/admin/orders', tag: 'Admin · Orders', summary: 'List / search / filter orders', auth: 'orders:read',
    query: [
      ['search', 'Free text: order number, customer name/email, phone, tracking no.'],
      ['orderNumber', 'Partial order number'], ['customerName', 'Partial name'], ['phone', 'Partial phone'], ['email', 'Partial email'],
      ['status', 'Filter', enumList(ORDER_STATUSES)], ['paymentStatus', 'Filter', enumList(PAYMENT_STATUSES)],
      ['paymentMethod', 'cod | online'], ['product', 'Product id contained in order'], ['customer', 'Customer user id'],
      ['from', 'ISO date (createdAt >=)'], ['to', 'ISO date (createdAt <=)'], ['hasCancellationRequest', 'true'],
      ['sort', 'newest | oldest | total-desc | total-asc | status'], ...pageQuery!,
    ],
    errors: [400, 401, 403],
  },
  { method: 'get', path: '/admin/orders/analytics', tag: 'Admin · Orders', summary: 'Revenue, status breakdown, daily series, top products', auth: 'orders:read', query: [['from', 'ISO date (default: 30 days ago)'], ['to', 'ISO date (default: now)']] },
  { method: 'get', path: '/admin/orders/cancellation-requests', tag: 'Admin · Orders', summary: 'Orders with pending cancellation requests', auth: 'orders:read', query: pageQuery },
  { method: 'post', path: '/admin/orders/expire-unpaid', tag: 'Admin · Orders', summary: 'Fail unpaid online orders older than N minutes (also runs on a timer)', auth: 'orders:manage', query: [['olderThanMinutes', 'Default ONLINE_PAYMENT_TIMEOUT_MIN']] },
  { method: 'get', path: '/admin/orders/number/{orderNumber}', tag: 'Admin · Orders', summary: 'Order details by order number', auth: 'orders:read', errors: [404] },
  { method: 'get', path: '/admin/orders/{id}', tag: 'Admin · Orders', summary: 'Order details incl. status history, payments, shipment, returns, refunds', auth: 'orders:read', errors: [404] },
  { method: 'patch', path: '/admin/orders/{id}', tag: 'Admin · Orders', summary: 'Update order information (billing address, customer note)', auth: 'orders:manage', body: S.updateOrderInfoSchema, errors: [404, 409] },
  { method: 'delete', path: '/admin/orders/{id}', tag: 'Admin · Orders', summary: 'Delete a cancelled or failed order with no payments, refunds or returns on record', auth: 'orders:delete', errors: [404, 409] },
  { method: 'patch', path: '/admin/orders/{id}/confirm', tag: 'Admin · Orders', summary: 'Confirm pending order', description: 'Online orders must be paid first.', auth: 'orders:manage', body: S.confirmOrderSchema, errors: [404, 409] },
  {
    method: 'patch', path: '/admin/orders/{id}/status', tag: 'Admin · Orders', summary: 'Update order status (validated transitions)', auth: 'orders:manage',
    description: 'Allowed: pending→confirmed|cancelled|failed; confirmed→processing|cancelled; processing→packed|cancelled; packed→shipped|cancelled; shipped→out_for_delivery|delivered|returned; out_for_delivery→delivered|returned; delivered→returned. "refunded" is set only by the refunds flow. Shipping requires an assigned courier. Delivered COD orders are marked paid.',
    body: S.updateStatusSchema, errors: [400, 404, 409],
  },
  { method: 'patch', path: '/admin/orders/{id}/shipping', tag: 'Admin · Orders', summary: 'Update shipping address / method (before shipment)', auth: 'orders:manage', body: S.updateShippingInfoSchema, errors: [404, 409] },
  { method: 'post', path: '/admin/orders/{id}/courier', tag: 'Admin · Shipping', summary: 'Assign courier (optionally book with Steadfast API)', auth: 'orders:manage', body: S.assignCourierSchema, errors: [400, 404, 409, 502] },
  { method: 'patch', path: '/admin/orders/{id}/tracking', tag: 'Admin · Shipping', summary: 'Add / change tracking number', auth: 'orders:manage', body: S.trackingSchema, errors: [404, 409] },
  { method: 'get', path: '/admin/orders/{id}/shipment', tag: 'Admin · Shipping', summary: 'Shipment with full tracking history', auth: 'orders:read', errors: [404] },
  { method: 'post', path: '/admin/orders/{id}/shipment/events', tag: 'Admin · Shipping', summary: 'Record shipment status (optionally advances order status)', auth: 'orders:manage', body: S.shipmentEventSchema, success: { status: 201, description: 'Recorded' }, errors: [404, 409] },
  { method: 'post', path: '/admin/orders/{id}/shipment/sync', tag: 'Admin · Shipping', summary: 'Pull latest status from Steadfast', auth: 'orders:manage', errors: [400, 404, 502] },
  { method: 'patch', path: '/admin/orders/{id}/cancel', tag: 'Admin · Orders', summary: 'Cancel order (before shipment)', auth: 'orders:manage', body: S.cancelOrderSchema, errors: [404, 409] },
  { method: 'patch', path: '/admin/orders/{id}/cancellation-request', tag: 'Admin · Orders', summary: 'Approve / reject cancellation request', auth: 'orders:manage', body: S.reviewCancellationSchema, errors: [404, 409] },
  { method: 'post', path: '/admin/orders/{id}/notes', tag: 'Admin · Orders', summary: 'Add internal or customer-visible note', description: 'Customer-visible notes notify the customer.', auth: 'orders:manage', body: S.orderNoteSchema, success: { status: 201, description: 'Note added' }, errors: [404] },

  // ---- Admin returns / refunds ----
  { method: 'get', path: '/admin/returns', tag: 'Admin · Returns & Refunds', summary: 'List return requests', auth: 'returns:manage', query: [['status', 'Filter', enumList(RETURN_STATUSES)], ['search', 'Return/order number'], ['refundRequested', 'true | false'], ...pageQuery!] },
  { method: 'get', path: '/admin/returns/{id}', tag: 'Admin · Returns & Refunds', summary: 'Return details', auth: 'returns:manage', errors: [404] },
  { method: 'patch', path: '/admin/returns/{id}/status', tag: 'Admin · Returns & Refunds', summary: 'Approve / reject / receive / complete return', description: 'requested→approved|rejected; approved→received|rejected; received→completed. "received" with restock=true puts items back in stock. Completing the last return marks the order "returned".', auth: 'returns:manage', body: S.updateReturnStatusSchema, errors: [404, 409] },
  { method: 'post', path: '/admin/refunds', tag: 'Admin · Returns & Refunds', summary: 'Create / process refund', description: 'Amount defaults to the return value (if returnId) or the full refundable balance. markCompleted=true records it as paid out immediately.', auth: 'refunds:manage', body: S.createRefundSchema, success: { status: 201, description: 'Refund created' }, errors: [400, 404, 409] },
  { method: 'get', path: '/admin/refunds', tag: 'Admin · Returns & Refunds', summary: 'List refunds', auth: 'refunds:manage', query: [['status', 'Filter', enumList(REFUND_STATUSES)], ['orderId', 'Order id'], ['search', 'Refund number'], ...pageQuery!] },
  { method: 'get', path: '/admin/refunds/{id}', tag: 'Admin · Returns & Refunds', summary: 'Refund details with history', auth: 'refunds:manage', errors: [404] },
  { method: 'patch', path: '/admin/refunds/{id}/status', tag: 'Admin · Returns & Refunds', summary: 'Update refund status', description: 'Completing updates payment refundedAmount/status and, when fully refunded, sets the order to "refunded".', auth: 'refunds:manage', body: S.updateRefundStatusSchema, errors: [404, 409] },

  // ---- Admin coupons ----
  { method: 'post', path: '/admin/coupons', tag: 'Admin · Coupons', summary: 'Create coupon', auth: 'coupons:manage', body: S.createCouponSchema, success: { status: 201, description: 'Created' }, errors: [400, 409] },
  { method: 'get', path: '/admin/coupons', tag: 'Admin · Coupons', summary: 'List coupons', auth: 'coupons:manage', query: [['search', 'Code'], ['isActive', 'true | false'], ...pageQuery!] },
  { method: 'get', path: '/admin/coupons/{id}', tag: 'Admin · Coupons', summary: 'Get coupon', auth: 'coupons:manage', errors: [404] },
  { method: 'patch', path: '/admin/coupons/{id}', tag: 'Admin · Coupons', summary: 'Update coupon', auth: 'coupons:manage', body: S.updateCouponSchema, errors: [400, 404] },
  { method: 'delete', path: '/admin/coupons/{id}', tag: 'Admin · Coupons', summary: 'Delete coupon (deactivates if used by orders)', auth: 'coupons:manage', errors: [404] },

  // ---- Storefront content (public) ----
  { method: 'get', path: '/banners/active', tag: 'Storefront', summary: 'Active banners: hero slider or promo cards', auth: 'none', query: [['placement', 'hero (default) | promo']], errors: [400] },
  { method: 'get', path: '/deals/active', tag: 'Storefront', summary: 'Running Deal of the Day (live product price, secondsRemaining for the countdown)', auth: 'none', query: [['limit', 'Max deals (default 5)']] },
  { method: 'get', path: '/looks', tag: 'Storefront', summary: 'Shop the Look cards with live product cards and fromPrice', auth: 'none', query: [['layout', 'feature | tile']] },
  { method: 'get', path: '/blog', tag: 'Storefront', summary: 'Published blog posts / health tips (no article body)', auth: 'none', query: [['tag', 'Exact tag'], ['featured', 'true'], ['search', 'Text'], ...pageQuery!] },
  { method: 'get', path: '/blog/{slug}', tag: 'Storefront', summary: 'One published post with sections and recommended products', auth: 'none', errors: [404] },
  { method: 'get', path: '/testimonials', tag: 'Storefront', summary: 'Active testimonials (e.g. the Expert Voice card)', auth: 'none', query: [['type', 'expert | customer']] },
  { method: 'get', path: '/instagram-posts', tag: 'Storefront', summary: 'Instagram grid', auth: 'none', query: [['limit', 'Default 12']] },
  { method: 'get', path: '/reviews/featured', tag: 'Storefront', summary: 'Reviews for the home page (featured first, topped up with recent 4-5 star)', auth: 'none', query: [['limit', 'Default 6']] },
  { method: 'get', path: '/reviews/summary', tag: 'Storefront', summary: 'Store-wide rating, e.g. "4.8 from 542 reviews"', auth: 'none' },
  { method: 'post', path: '/newsletter/subscribe', tag: 'Storefront', summary: 'Subscribe to the newsletter (sends a welcome email)', description: '201 when new, 200 when already subscribed. Re-subscribing after unsubscribing is allowed.', auth: 'none', body: C.subscribeSchema, success: { status: 201, description: 'Subscribed' }, errors: [429] },
  { method: 'post', path: '/newsletter/unsubscribe', tag: 'Storefront', summary: 'Unsubscribe with the token from the email link', auth: 'none', body: C.unsubscribeSchema, errors: [404] },
  { method: 'get', path: '/newsletter/unsubscribe', tag: 'Storefront', summary: 'One-click unsubscribe link used in emails (returns an HTML page)', auth: 'none', query: [['token', 'From the email']], errors: [404] },

  // ---- Product reviews (customer) ----
  { method: 'get', path: '/products/{idOrSlug}/reviews', tag: 'Reviews', summary: 'Approved reviews for a product + rating summary and distribution', auth: 'none', query: [['rating', '1-5'], ['sort', 'newest | highest | lowest'], ...pageQuery!], errors: [404] },
  { method: 'post', path: '/products/{idOrSlug}/reviews', tag: 'Reviews', summary: 'Write a review (one per product)', description: 'Customers who received the product in a delivered order are marked verified and published immediately; others wait for moderation.', auth: 'user', body: C.createReviewSchema, success: { status: 201, description: 'Created' }, errors: [404, 409, 429] },
  { method: 'get', path: '/reviews/my-reviews', tag: 'Reviews', summary: 'My reviews (any status)', auth: 'user', query: pageQuery },
  { method: 'patch', path: '/reviews/{id}', tag: 'Reviews', summary: 'Edit my review (non-verified reviews go back to moderation)', auth: 'user', body: C.updateReviewSchema, errors: [404] },
  { method: 'delete', path: '/reviews/{id}', tag: 'Reviews', summary: 'Delete my review', auth: 'user', errors: [404] },

  // ---- Admin content ----
  { method: 'post', path: '/admin/banners', tag: 'Admin · Content', summary: 'Create banner — placement "promo" makes a promo card (with badgeText, accent)', auth: 'content:manage', body: createBannerSchema, success: { status: 201, description: 'Created' } },
  { method: 'post', path: '/products/{id}/images', tag: 'Admin · Product images', summary: 'Upload product images from the device', description: 'multipart/form-data with "files" (up to 10) or "file", plus optional "alt". JPG/PNG/WebP/GIF, max 5MB each, max 20 images per product. A JSON body { url, alt?, order? } still adds an image by link.', auth: 'catalog:manage', multipart: true, multipartSchema: { type: 'object', properties: { files: { type: 'array', items: { type: 'string', format: 'binary' }, maxItems: 10 }, file: { type: 'string', format: 'binary' }, alt: { type: 'string', maxLength: 250 } } }, success: { status: 201, description: 'Updated product with the new images (url = /uploads/product/...)' }, errors: [400, 404] },
  { method: 'delete', path: '/products/{id}/images/{imageId}', tag: 'Admin · Product images', summary: 'Remove a product image (its uploaded file is deleted when nothing else uses it)', auth: 'catalog:manage', errors: [404] },
  { method: 'post', path: '/admin/uploads/product', tag: 'Admin · Product images', summary: 'Upload a catalog image before saving (product, variation, category, brand; field "file", max 5MB)', auth: 'catalog:manage', multipart: true, success: { status: 201, description: 'Returns { id, url } — put url in images[].url, thumbnail, image or logo' }, errors: [400] },
  { method: 'post', path: '/admin/uploads/content', tag: 'Admin · Content', summary: 'Upload an image for blog, deals, looks, testimonials or Instagram (field "file", max 5MB)', auth: 'content:manage', multipart: true, success: { status: 201, description: 'Returns { id, url }' } },
  ...([
    ['deals', 'Deal of the Day', C.createDealSchema, C.updateDealSchema, true, [['status', 'active | upcoming | expired']]],
    ['looks', 'Shop the Look', C.createLookSchema, C.updateLookSchema, true, []],
    ['blog', 'Blog post', C.createBlogPostSchema, C.updateBlogPostSchema, false, [['isPublished', 'true | false']]],
    ['testimonials', 'Testimonial', C.createTestimonialSchema, C.updateTestimonialSchema, true, [['type', 'expert | customer']]],
    ['instagram-posts', 'Instagram post', C.createInstagramPostSchema, C.updateInstagramPostSchema, true, []],
  ] as const).flatMap(([path, label, createSchema, updateSchema, reorder, extraQuery]): Op[] => [
    { method: 'get', path: `/admin/${path}`, tag: 'Admin · Content', summary: `List ${label}s`, auth: 'content:manage', query: [['search', 'Text'], ['isActive', 'true | false'], ...extraQuery, ...pageQuery!] },
    { method: 'post', path: `/admin/${path}`, tag: 'Admin · Content', summary: `Create ${label}`, auth: 'content:manage', body: createSchema, success: { status: 201, description: 'Created' } },
    ...(reorder
      ? [{ method: 'patch' as const, path: `/admin/${path}/reorder`, tag: 'Admin · Content', summary: `Reorder ${label}s`, auth: 'content:manage' as const, body: reorderSchema }]
      : []),
    { method: 'get', path: `/admin/${path}/{id}`, tag: 'Admin · Content', summary: `Get ${label}`, auth: 'content:manage', errors: [404] },
    { method: 'patch', path: `/admin/${path}/{id}`, tag: 'Admin · Content', summary: `Update ${label}`, auth: 'content:manage', body: updateSchema, errors: [404] },
    { method: 'delete', path: `/admin/${path}/{id}`, tag: 'Admin · Content', summary: `Delete ${label}`, auth: 'content:manage', errors: [404] },
  ]),

  // ---- Admin reviews & newsletter ----
  { method: 'get', path: '/admin/reviews', tag: 'Admin · Reviews & Newsletter', summary: 'List reviews for moderation', auth: 'reviews:manage', query: [['status', 'pending,approved,rejected'], ['product', 'Product id'], ['rating', '1-5'], ['isFeatured', 'true | false'], ['search', 'Text'], ...pageQuery!] },
  { method: 'get', path: '/admin/reviews/{id}', tag: 'Admin · Reviews & Newsletter', summary: 'Review details', auth: 'reviews:manage', errors: [404] },
  { method: 'patch', path: '/admin/reviews/{id}', tag: 'Admin · Reviews & Newsletter', summary: 'Approve / reject / feature / reply', description: 'Only approved reviews can be featured. Product rating is recalculated.', auth: 'reviews:manage', body: C.moderateReviewSchema, errors: [400, 404] },
  { method: 'delete', path: '/admin/reviews/{id}', tag: 'Admin · Reviews & Newsletter', summary: 'Delete review', auth: 'reviews:manage', errors: [404] },
  { method: 'get', path: '/admin/newsletter', tag: 'Admin · Reviews & Newsletter', summary: 'List subscribers (+ counts)', auth: 'content:manage', query: [['status', 'subscribed | unsubscribed'], ['search', 'Email or name'], ...pageQuery!] },
  { method: 'get', path: '/admin/newsletter/export', tag: 'Admin · Reviews & Newsletter', summary: 'Download subscribers as CSV', auth: 'content:manage', query: [['status', 'subscribed | unsubscribed']] },
  { method: 'post', path: '/admin/newsletter', tag: 'Admin · Reviews & Newsletter', summary: 'Add subscriber (no welcome email)', auth: 'content:manage', body: C.adminSubscriberSchema, success: { status: 201, description: 'Added' } },
  { method: 'get', path: '/admin/newsletter/{id}', tag: 'Admin · Reviews & Newsletter', summary: 'Get subscriber', auth: 'content:manage', errors: [404] },
  { method: 'patch', path: '/admin/newsletter/{id}', tag: 'Admin · Reviews & Newsletter', summary: 'Update subscriber name / status', auth: 'content:manage', body: C.updateSubscriberSchema, errors: [404] },
  { method: 'delete', path: '/admin/newsletter/{id}', tag: 'Admin · Reviews & Newsletter', summary: 'Delete subscriber', auth: 'content:manage', errors: [404] },

  // ---- Staff, roles & permissions ----
  { method: 'get', path: '/admin/permissions', tag: 'Admin · Staff & Roles', summary: 'List every permission (assignable = can be given to custom roles)', auth: 'staff:manage' },
  { method: 'get', path: '/admin/roles', tag: 'Admin · Staff & Roles', summary: 'List roles (built-in + custom) with permissions and user counts', auth: 'staff:manage' },
  { method: 'post', path: '/admin/roles', tag: 'Admin · Staff & Roles', summary: 'Create a custom role (key is derived from name if omitted)', auth: 'staff:manage', body: R.createRoleSchema, bodyExample: { name: 'Content Editor', permissions: ['dashboard:access', 'content:manage'] }, success: { status: 201, description: 'Created' }, errors: [400, 409] },
  { method: 'get', path: '/admin/roles/{key}', tag: 'Admin · Staff & Roles', summary: 'Get a role', auth: 'staff:manage', errors: [404] },
  { method: 'patch', path: '/admin/roles/{key}', tag: 'Admin · Staff & Roles', summary: 'Edit a role (admin and user roles are fixed)', auth: 'staff:manage', body: R.updateRoleSchema, errors: [400, 404] },
  { method: 'delete', path: '/admin/roles/{key}', tag: 'Admin · Staff & Roles', summary: 'Delete a custom role (must have no users)', auth: 'staff:manage', errors: [400, 404, 409] },
  { method: 'get', path: '/admin/users', tag: 'Admin · Staff & Roles', summary: 'List accounts', auth: 'staff:manage', query: [['type', 'staff | customer'], ['role', 'Exact role key'], ['search', 'Name or email'], ...pageQuery!] },
  { method: 'post', path: '/admin/users', tag: 'Admin · Staff & Roles', summary: 'Create a staff account with a role', auth: 'staff:manage', body: R.createUserSchema, bodyExample: { fullName: 'Sales Agent', email: 'sales@example.com', password: 'Staff1234', role: 'sales' }, success: { status: 201, description: 'Created' }, errors: [400, 409] },
  { method: 'get', path: '/admin/users/{id}', tag: 'Admin · Staff & Roles', summary: 'Get an account with its effective permissions', auth: 'staff:manage', errors: [404] },
  { method: 'patch', path: '/admin/users/{id}', tag: 'Admin · Staff & Roles', summary: 'Change name or role (grant / revoke dashboard access)', description: 'Takes effect on the next request. You cannot change your own role, and the last admin cannot be demoted.', auth: 'staff:manage', body: R.updateUserSchema, bodyExample: { role: 'manager' }, errors: [400, 404] },
  { method: 'get', path: '/admin/customers', tag: 'Admin · Staff & Roles', summary: 'List customers (read-only)', auth: 'customers:read', query: [['search', 'Name or email'], ...pageQuery!] },
  { method: 'get', path: '/admin/customers/{id}', tag: 'Admin · Staff & Roles', summary: 'Get a customer', auth: 'customers:read', errors: [404] },
];

const buildOperation = (op: Op): Record<string, unknown> => {
  const params: unknown[] = [];
  for (const m of op.path.matchAll(/\{(\w+)\}/g)) {
    params.push({ name: m[1], in: 'path', required: true, schema: { type: 'string' } });
  }
  for (const [name, description, schema] of op.query ?? []) {
    params.push({ name, in: 'query', required: false, description, schema: schema ?? { type: 'string' } });
  }
  for (const [name, description] of op.headers ?? []) {
    params.push({ name, in: 'header', required: false, description, schema: { type: 'string' } });
  }

  const errors = new Set(op.errors ?? []);
  if (op.auth !== 'none' && op.auth !== 'optional') errors.add(401);
  if (op.auth !== 'none' && op.auth !== 'optional' && op.auth !== 'user') errors.add(403);
  if (op.body) errors.add(400);

  const responses: Record<string, unknown> = {
    [String(op.success?.status ?? 200)]: {
      description: op.success?.description ?? 'Success',
      content: {
        'application/json': {
          schema: { $ref: '#/components/schemas/Success' },
          ...(op.success?.example ? { example: op.success.example } : {}),
        },
      },
    },
  };
  for (const code of [...errors].sort()) {
    responses[String(code)] = {
      description: ERROR_TEXT[code] ?? 'Error',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
    };
  }

  return {
    tags: [op.tag],
    summary: op.summary,
    description: [`**Auth:** ${AUTH_TEXT[op.auth]}`, op.description].filter(Boolean).join('\n\n'),
    ...(op.auth === 'none' ? { security: [] } : op.auth === 'optional' ? { security: [{}, { bearerAuth: [] }] } : {}),
    ...(params.length ? { parameters: params } : {}),
    ...(op.body
      ? {
          requestBody: {
            required: true,
            content: {
              'application/json': {
                schema: jsonSchema(op.body),
                ...(op.bodyExample ? { example: op.bodyExample } : {}),
              },
            },
          },
        }
      : op.multipart
        ? {
            requestBody: {
              required: true,
              content: {
                'multipart/form-data': {
                  schema: op.multipartSchema ?? { type: 'object', properties: { file: { type: 'string', format: 'binary' } }, required: ['file'] },
                },
              },
            },
          }
        : {}),
    responses,
  };
};

export const buildOpenApiSpec = (serverUrl: string): Record<string, unknown> => {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of ops) {
    paths[op.path] ??= {};
    paths[op.path][op.method] = buildOperation(op);
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'OralCare API — Orders & Storefront Content',
      version: '1.0.0',
      description:
        'Cart, checkout, orders, payments, shipping, returns, refunds, coupons and notifications. ' +
        'All endpoints are under `/api/v1`. Auth: `Authorization: Bearer <accessToken>` from `POST /auth/login`. ' +
        'Roles: `user` (customer), `manager` (orders & returns), `admin` (everything incl. refunds & coupons).',
    },
    servers: [{ url: `${serverUrl}/api/v1` }],
    security: [{ bearerAuth: [] }],
    tags: [
      'Cart', 'Orders', 'Returns', 'Payments', 'Shipping', 'Notifications',
      'Admin · Orders', 'Admin · Shipping', 'Admin · Returns & Refunds', 'Admin · Coupons',
      'Storefront', 'Reviews', 'Admin · Content', 'Admin · Reviews & Newsletter',
    ].map((name) => ({ name })),
    components: {
      securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
      schemas: {
        Success: {
          type: 'object',
          properties: { success: { type: 'boolean', const: true }, message: { type: 'string' }, data: {} },
        },
        Error: {
          type: 'object',
          properties: {
            success: { type: 'boolean', const: false },
            message: { type: 'string', example: 'Insufficient stock for one or more items' },
            details: { description: 'Field errors or per-item issues' },
          },
        },
      },
    },
    paths,
  };
};

export const OPENAPI_OPERATION_COUNT = ops.length;
