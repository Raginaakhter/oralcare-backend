import { Types } from 'mongoose';
import { Order, IOrder } from '../models/order.model';
import { Shipment, IShipment } from '../models/shipment.model';
import { Cart } from '../models/cart.model';
import {
  SHIPPING_METHODS,
  SHIPMENT_TO_ORDER_STATUS,
  canTransition,
  OrderStatus,
  ShipmentStatus,
} from '../config/order.config';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { runInTransaction } from '../utils/transaction';
import { buildQuote, LineInput } from './pricing.service';
import { cartToLineInputs } from './cart.service';
import { transitionOrder, Actor } from './orderStatus.service';
import { notifyOrderStatus } from './notification.service';
import {
  steadfastConfigured,
  createSteadfastConsignment,
  getSteadfastStatus,
} from './couriers/steadfast';
import type { AssignCourierInput, ShipmentEventInput } from '../schemas/order.schemas';

const COURIER_ASSIGNABLE: readonly OrderStatus[] = ['confirmed', 'processing', 'packed'];
const TRACKING_EDITABLE: readonly OrderStatus[] = [
  'confirmed',
  'processing',
  'packed',
  'shipped',
  'out_for_delivery',
];

export const listShippingMethods = () => ({
  methods: SHIPPING_METHODS,
  freeShippingThreshold: ENV.FREE_SHIPPING_THRESHOLD || null,
  currency: ENV.CURRENCY,
});

export const calculateShipping = async (
  userId: string,
  input: { shippingMethod: string; source: 'cart' | 'buy_now'; items?: LineInput[]; couponCode?: string }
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
    strict: false,
  });
  return {
    shipping: quote.shipping,
    subtotal: quote.subtotal,
    discount: quote.discount,
    grandTotal: quote.grandTotal,
    currency: quote.currency,
    issues: quote.issues,
    ...(quote.couponError ? { couponError: quote.couponError } : {}),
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
    throw new AppError(`Courier can only be assigned to confirmed/processing/packed orders (current: "${current.status}")`, 409);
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
      { new: true, session }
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
      { new: true, upsert: true, session }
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
      { new: true, session }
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
      { new: true, session }
    );
    if (!shipment) throw new AppError('No shipment for this order — assign a courier first', 404);

    let order: IOrder | null = await Order.findById(orderId).session(session);
    if (!order) throw new AppError('Order not found', 404);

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
    return { order, shipment, orderStatusChanged: changed };
  });
  if (res.orderStatusChanged) await notifyOrderStatus(res.order, res.orderStatusChanged);
  return res;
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
