import { ENV } from '../../config/env';
import { AppError } from '../../utils/AppError';
import type { IOrder } from '../../models/order.model';
import type { ShipmentStatus } from '../../config/order.config';

/**
 * Steadfast Courier (packzy) API adapter — endpoints: POST /create_order,
 * GET /status_by_cid/:id; auth via Api-Key / Secret-Key headers.
 * Verify field names against your Steadfast merchant API docs before go-live.
 * Enabled only when STEADFAST_API_KEY and STEADFAST_SECRET_KEY are set.
 */

export const steadfastConfigured = (): boolean =>
  Boolean(ENV.STEADFAST_API_KEY && ENV.STEADFAST_SECRET_KEY);

/** Maps Steadfast `delivery_status` values onto our shipment statuses. */
export const STEADFAST_STATUS_MAP: Record<string, ShipmentStatus> = {
  pending: 'booked',
  in_review: 'booked',
  hold: 'on_hold',
  unknown: 'on_hold',
  delivered_approval_pending: 'delivered',
  partial_delivered_approval_pending: 'partial_delivered',
  cancelled_approval_pending: 'cancelled',
  unknown_approval_pending: 'on_hold',
  delivered: 'delivered',
  partial_delivered: 'partial_delivered',
  cancelled: 'returned_to_sender',
};

interface SteadfastResponse {
  status?: number;
  message?: string;
  delivery_status?: string;
  consignment?: {
    consignment_id?: number | string;
    tracking_code?: string;
    status?: string;
  };
  [k: string]: unknown;
}

const call = async (path: string, init: RequestInit = {}): Promise<SteadfastResponse> => {
  if (!steadfastConfigured()) {
    throw new AppError('Steadfast courier API is not configured', 400);
  }
  let res: Response;
  try {
    res = await fetch(`${ENV.STEADFAST_BASE_URL}${path}`, {
      ...init,
      headers: {
        'Api-Key': ENV.STEADFAST_API_KEY,
        'Secret-Key': ENV.STEADFAST_SECRET_KEY,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    throw new AppError('Could not reach Steadfast courier API', 502);
  }
  const body = (await res.json().catch(() => ({}))) as SteadfastResponse;
  if (!res.ok || (typeof body.status === 'number' && body.status !== 200)) {
    throw new AppError(`Steadfast API error: ${body.message ?? res.statusText}`, 502, {
      courierResponse: body,
    });
  }
  return body;
};

/** Steadfast expects an 11-digit local number (01XXXXXXXXX). */
const localPhone = (p: string): string => {
  const digits = p.replace(/\D/g, '');
  return digits.length > 11 ? digits.slice(-11) : digits;
};

export const createSteadfastConsignment = async (
  order: IOrder,
  note?: string
): Promise<{ consignmentId: string; trackingCode: string; trackingUrl: string; status: ShipmentStatus; raw: unknown }> => {
  const a = order.shippingAddress;
  const codAmount = order.paymentMethod === 'cod' && order.paymentStatus !== 'paid' ? order.grandTotal : 0;
  const body = await call('/create_order', {
    method: 'POST',
    body: JSON.stringify({
      invoice: order.orderNumber,
      recipient_name: a.fullName,
      recipient_phone: localPhone(a.phone),
      recipient_address: [a.addressLine1, a.addressLine2, a.area, a.city, a.district, a.postalCode]
        .filter(Boolean)
        .join(', ')
        .slice(0, 250),
      cod_amount: codAmount,
      note: note ?? order.customerNote ?? '',
    }),
  });
  const c = body.consignment;
  if (!c?.consignment_id || !c.tracking_code) {
    throw new AppError('Steadfast API returned no consignment', 502, { courierResponse: body });
  }
  return {
    consignmentId: String(c.consignment_id),
    trackingCode: c.tracking_code,
    trackingUrl: ENV.STEADFAST_TRACKING_URL.replace('{code}', encodeURIComponent(c.tracking_code)),
    status: STEADFAST_STATUS_MAP[c.status ?? ''] ?? 'booked',
    raw: body,
  };
};

export const getSteadfastStatus = async (
  consignmentId: string
): Promise<{ courierStatus: string; status: ShipmentStatus; raw: unknown }> => {
  const body = await call(`/status_by_cid/${encodeURIComponent(consignmentId)}`);
  const courierStatus = String(body.delivery_status ?? 'unknown');
  return { courierStatus, status: STEADFAST_STATUS_MAP[courierStatus] ?? 'on_hold', raw: body };
};
