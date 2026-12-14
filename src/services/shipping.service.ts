import { Types } from 'mongoose';
import { Order, IOrder } from '../models/order.model';
import { Shipment, IShipment } from '../models/shipment.model';
import { Cart } from '../models/cart.model';
import {
  SHIPMENT_TO_ORDER_STATUS,
  SHIPMENT_IN_TRANSIT_STATUSES,
  canTransition,
  OrderStatus,
  ShipmentStatus,
  PaymentMethod,
} from '../config/order.config';
import { AppError } from '../utils/AppError';
import { listShippingMethods } from './shippingMethods.service';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated } from '../utils/query';
import { runInTransaction } from '../utils/transaction';
import { buildQuote, LineInput } from './pricing.service';
import { cartToLineInputs } from './cart.service';
import { transitionOrder, Actor } from './orderStatus.service';
import { notifyOrderShipped, notifyOrderStatus } from './notification.service';
import {
  steadfastConfigured,
  createSteadfastConsignment,
  getSteadfastStatus,
} from './couriers/steadfast';
import type { AssignCourierInput, ShipmentEventInput } from '../schemas/order.schemas';

const COURIER_ASSIGNABLE: readonly OrderStatus[] = ['confirmed', 'processing'];
const TRACKING_EDITABLE: readonly OrderStatus[] = ['confirmed', 'processing'];

export { listShippingMethods };

export const calculateShipping = async (
  userId: string,
  input: {
    shippingMethod: string;
    source: 'cart' | 'buy_now';
    items?: LineInput[];
    couponCode?: string;
    paymentMethod?: PaymentMethod;
    district?: string;
  }
) => {
  let items = input.items ?? [];
  if (input.source === 'cart') {
    const cart = await Cart.findOne({ user: userId });
    items = cart ? cartToLineInputs(cart) : [];
  }
  const quote = await buildQuote({
    userId,
    items,
    couponCode: input.couponCode,
    shippingMethod: input.shippingMethod,
    paymentMethod: input.paymentMethod,
    district: input.district,
    strict: false,
  });
  return {
    shipping: quote.shipping,
    subtotal: quote.subtotal,
    discount: quote.discount,
    vat: quote.vat,
    grandTotal: quote.grandTotal,
    totalWeightKg: quote.totalWeightKg,
    currency: quote.currency,
    issues: quote.issues,
    ...(quote.couponError ? { couponError: quote.couponError } : {}),
    ...(quote.shippingError ? { shippingError: quote.shippingError } : {}),
    ...(quote.paymentError ? { paymentError: quote.paymentError } : {}),
  };
};

const oid = (id: string | null) => (id ? new Types.ObjectId(id) : null);

/**
 * Assigns a courier. For Steadfast with createConsignment=true the parcel is
 * booked through their API first (an external call cannot be rolled back, so
 * it happens before the DB transaction).
 */
export const assignCourier = async (
  orderId: string,
  input: AssignCourierInput,
  actor: Actor
): Promise<{ order: IOrder; shipment: IShipment }> => {
  const current = await Order.findById(orderId);
  if (!current) throw new AppError('Order not found', 404);
  if (!COURIER_ASSIGNABLE.includes(current.status)) {
    throw new AppError(`Courier can only be assigned to confirmed/processing orders (current: "${current.status}")`, 409);
  }

  let trackingNumber = input.trackingNumber;
  let trackingUrl = input.trackingUrl;
  let consignmentId = input.consignmentId;
  let status: ShipmentStatus = trackingNumber ? 'booked' : 'pending';
  let providerResponse: unknown;

  if (input.createConsignment) {
    if (input.provider !== 'steadfast') {
      throw new AppError('Automatic consignment creation is only supported for Steadfast', 400);
    }
    if (!steadfastConfigured()) throw new AppError('Steadfast courier API is not configured', 400);
    const existing = await Shipment.findOne({ order: current._id, provider: 'steadfast' });
    if (existing?.consignmentId) {
      throw new AppError('A Steadfast consignment already exists for this order', 409);
    }
    const c = await createSteadfastConsignment(current, input.note);
    trackingNumber = c.trackingCode;
    trackingUrl = c.trackingUrl;
    consignmentId = c.consignmentId;
    status = c.status;
    providerResponse = c.raw;
  }

  const now = new Date();
  return runInTransaction(async (session) => {
    const courier = {
      provider: input.provider,
      name: input.courierName ?? input.provider,
      consignmentId,
      trackingNumber,
      trackingUrl,
      assignedAt: now,
      assignedBy: oid(actor.id),
    };
    const order = await Order.findOneAndUpdate(
      { _id: orderId, status: { $in: COURIER_ASSIGNABLE } },
      { $set: { courier } },
      { returnDocument: 'after', session }
    );
    if (!order) throw new AppError('Order status changed, please retry', 409);

    const shipment = await Shipment.findOneAndUpdate(
      { order: order._id },
      {
        $set: {
          provider: input.provider,
          courierName: courier.name,
          consignmentId,
          trackingNumber,
          trackingUrl,
          status,
          codAmount: order.paymentMethod === 'cod' && order.paymentStatus !== 'paid' ? order.grandTotal : 0,
          assignedBy: oid(actor.id),
          assignedAt: now,
          ...(providerResponse ? { providerResponse } : {}),
        },
        $push: {
          events: {
            status,
            description: `Courier assigned: ${courier.name}${trackingNumber ? ` (tracking ${trackingNumber})` : ''}`,
            source: 'admin',
            createdBy: oid(actor.id),
            createdAt: now,
          },
        },
      },
      { returnDocument: 'after', upsert: true, session }
    );
    return { order, shipment: shipment! };
  });
};

export const updateTracking = async (
  orderId: string,
  input: { trackingNumber: string; trackingUrl?: string },
  actor: Actor
): Promise<{ order: IOrder; shipment: IShipment }> =>
  runInTransaction(async (session) => {
    const order = await Order.findOne({ _id: orderId }).session(session);
    if (!order) throw new AppError('Order not found', 404);
    if (!order.courier?.provider) throw new AppError('Assign a courier first', 409);
    if (!TRACKING_EDITABLE.includes(order.status)) {
      throw new AppError(`Tracking cannot be changed for "${order.status}" orders`, 409);
    }
    order.courier.trackingNumber = input.trackingNumber;
    if (input.trackingUrl) order.courier.trackingUrl = input.trackingUrl;
    order.markModified('courier');
    await order.save({ session });

    const shipment = await Shipment.findOneAndUpdate(
      { order: order._id },
      {
        $set: {
          trackingNumber: input.trackingNumber,
          ...(input.trackingUrl ? { trackingUrl: input.trackingUrl } : {}),
        },
        $push: {
          events: {
            status: 'booked',
            description: `Tracking number set: ${input.trackingNumber}`,
            source: 'admin',
            createdBy: oid(actor.id),
            createdAt: new Date(),
          },
        },
      },
      { returnDocument: 'after', session }
    );
    if (!shipment) throw new AppError('Shipment not found', 404);
    return { order, shipment };
  });

/**
 * Records a shipment event; optionally moves the order along with it
 * (only if that transition is legal from the current order status).
 */
export const addShipmentEvent = async (
  orderId: string,
  input: ShipmentEventInput & { source?: 'admin' | 'courier' },
  actor: Actor
): Promise<{ order: IOrder; shipment: IShipment; orderStatusChanged: OrderStatus | null }> => {
  const res = await runInTransaction(async (session) => {
    const shipment = await Shipment.findOneAndUpdate(
      { order: orderId },
      {
        $set: { status: input.status },
        $push: {
          events: {
            status: input.status,
            description: input.description,
            location: input.location,
            source: input.source ?? 'admin',
            createdBy: oid(actor.id),
            createdAt: new Date(),
          },
        },
      },
      { returnDocument: 'after', session }
    );
    if (!shipment) throw new AppError('No shipment for this order — assign a courier first', 404);

    let order: IOrder | null = await Order.findById(orderId).session(session);
    if (!order) throw new AppError('Order not found', 404);

    // First courier pickup: remember when the parcel left (used for delivery
    // estimates) and tell the customer once. The order itself stays "processing".
    let firstPickup = false;
    if (
      SHIPMENT_IN_TRANSIT_STATUSES.includes(input.status) &&
      COURIER_ASSIGNABLE.includes(order.status) &&
      !order.shippedAt
    ) {
      const stamped = await Order.findOneAndUpdate(
        { _id: order._id, shippedAt: null },
        { $set: { shippedAt: new Date() } },
        { returnDocument: 'after', session }
      );
      if (stamped) {
        order = stamped;
        firstPickup = true;
      }
    }

    let changed: OrderStatus | null = null;
    const target = SHIPMENT_TO_ORDER_STATUS[input.status];
    if (input.syncOrderStatus && target && target !== order.status && canTransition(order.status, target)) {
      order = await transitionOrder(order, target, actor, session, {
        note: `Shipment update: ${input.status}${input.description ? ` — ${input.description}` : ''}`,
        customerNote: input.description,
        skipShipmentEvent: true,
      });
      changed = target;
    }
    return { order, shipment, orderStatusChanged: changed, firstPickup };
  });
  if (res.firstPickup) await notifyOrderShipped(res.order);
  if (res.orderStatusChanged) await notifyOrderStatus(res.order, res.orderStatusChanged);
  return { order: res.order, shipment: res.shipment, orderStatusChanged: res.orderStatusChanged };
};

/** Pulls the latest status from the courier API (Steadfast) and records it. */
export const syncShipmentFromCourier = async (orderId: string, actor: Actor) => {
  const shipment = await Shipment.findOne({ order: orderId });
  if (!shipment) throw new AppError('No shipment for this order', 404);
  if (shipment.provider !== 'steadfast' || !shipment.consignmentId) {
    throw new AppError('Live sync is only available for Steadfast consignments', 400);
  }
  const { courierStatus, status } = await getSteadfastStatus(shipment.consignmentId);
  await Shipment.updateOne({ _id: shipment._id }, { $set: { lastSyncedAt: new Date() } });
  if (status === shipment.status) {
    return { changed: false, courierStatus, shipmentStatus: status };
  }
  const res = await addShipmentEvent(
    orderId,
    { status, description: `Courier status: ${courierStatus}`, syncOrderStatus: true, source: 'courier' },
    actor
  );
  return { changed: true, courierStatus, shipmentStatus: status, orderStatusChanged: res.orderStatusChanged };
};

export const getShipment = async (orderId: string): Promise<IShipment | null> =>
  Shipment.findOne({ order: orderId }).populate('events.createdBy', 'fullName role');

// ---------------------------------------------------------------------------
// All shipments (GET /admin/shipments) — from our own records, no courier API.
// ---------------------------------------------------------------------------

export const listShipments = async (q: {
  status?: ShipmentStatus[];
  provider?: string[];
  search?: string;
  from?: Date;
  to?: Date;
  page?: number;
  limit?: number;
}) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const base: Record<string, unknown> = {};
  if (q.provider?.length) base.provider = { $in: q.provider };
  if (q.from || q.to) base.assignedAt = { ...(q.from ? { $gte: q.from } : {}), ...(q.to ? { $lte: q.to } : {}) };
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    const orders = await Order.find({
      $or: [{ orderNumber: re }, { customerName: re }, { 'shippingAddress.phone': re }, { 'shippingAddress.city': re }],
    })
      .select('_id')
      .limit(1000)
      .lean();
    base.$or = [{ trackingNumber: re }, { consignmentId: re }, { courierName: re }, { order: { $in: orders.map((o) => o._id) } }];
  }
  const filter = q.status?.length ? { ...base, status: { $in: q.status } } : base;

  const [items, total, byStatus, cod] = await Promise.all([
    Shipment.find(filter)
      .sort({ updatedAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('order', 'orderNumber customerName shippingAddress status paymentMethod paymentStatus grandTotal')
      .lean(),
    Shipment.countDocuments(filter),
    Shipment.aggregate<{ _id: string; count: number }>([{ $match: base }, { $group: { _id: '$status', count: { $sum: 1 } } }]),
    Shipment.aggregate<{ amount: number }>([
      { $match: { ...base, status: { $nin: ['delivered', 'returned_to_sender', 'cancelled'] } } },
      { $group: { _id: null, amount: { $sum: '$codAmount' } } },
    ]),
  ]);

  return {
    ...paginated(
      items.map((s) => {
        const o = s.order as unknown as {
          _id: Types.ObjectId;
          orderNumber: string;
          customerName: string;
          shippingAddress?: { city?: string; district?: string; phone?: string; fullName?: string };
          status: string;
          paymentMethod: string;
          paymentStatus: string;
          grandTotal: number;
        } | null;
        const last = s.events[s.events.length - 1];
        return {
          _id: s._id,
          orderId: o?._id ?? s.order,
          orderNumber: o?.orderNumber ?? null,
          customer: o?.shippingAddress?.fullName ?? o?.customerName ?? null,
          phone: o?.shippingAddress?.phone ?? null,
          city: o?.shippingAddress?.city ?? null,
          district: o?.shippingAddress?.district ?? null,
          orderStatus: o?.status ?? null,
          paymentMethod: o?.paymentMethod ?? null,
          paymentStatus: o?.paymentStatus ?? null,
          provider: s.provider,
          courierName: s.courierName,
          trackingNumber: s.trackingNumber ?? null,
          trackingUrl: s.trackingUrl ?? null,
          consignmentId: s.consignmentId ?? null,
          status: s.status,
          codAmount: s.codAmount,
          lastEvent: last ? { status: last.status, description: last.description, location: last.location, at: last.createdAt } : null,
          eventCount: s.events.length,
          assignedAt: s.assignedAt,
          updatedAt: s.updatedAt,
        };
      }),
      total,
      page,
      pageSize
    ),
    counts: Object.fromEntries(byStatus.map((r) => [r._id, r.count])),
    codInTransit: cod[0]?.amount ?? 0,
  };
};
