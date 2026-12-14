import { QueryFilter, Types } from 'mongoose';
import { Order } from '../models/order.model';
import { OrderReturn, IOrderReturn } from '../models/orderReturn.model';
import {
  ACTIVE_RETURN_STATUSES,
  RETURN_STATUS_TRANSITIONS,
  ReturnStatus,
} from '../config/order.config';
import { ENV } from '../config/env';
import { AppError } from '../utils/AppError';
import { runInTransaction } from '../utils/transaction';
import { generateReturnNumber, roundMoney } from '../utils/orderNumbers';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';
import { releaseStock } from './inventory.service';
import { transitionOrder, Actor } from './orderStatus.service';
import { notify, notifyOrderStatus } from './notification.service';
import { alertStaff } from './staffAlert.service';
import type {
  CreateReturnInput,
  RefundRequestInput,
  UpdateReturnStatusInput,
} from '../schemas/order.schemas';

const oid = (id: string | null) => (id ? new Types.ObjectId(id) : null);

/** Quantity of each order item already held by active returns. */
const heldQuantities = async (
  orderId: Types.ObjectId,
  session: import('mongoose').ClientSession | null,
  statuses: readonly ReturnStatus[] = ACTIVE_RETURN_STATUSES
): Promise<Map<string, number>> => {
  const returns = await OrderReturn.find({ order: orderId, status: { $in: statuses } }).session(session);
  const held = new Map<string, number>();
  for (const r of returns) {
    for (const i of r.items) {
      const k = i.orderItemId.toString();
      held.set(k, (held.get(k) ?? 0) + i.quantity);
    }
  }
  return held;
};

export const createReturn = async (
  userId: string,
  orderId: string,
  input: CreateReturnInput
): Promise<IOrderReturn> => {
  const returnNumber = await generateReturnNumber();
  const created = await createReturnTx(userId, orderId, input, returnNumber);
  await alertStaff('return_request', {
    kind: 'return',
    title: `Return requested: ${created.returnNumber}`,
    body: `A customer asked to return ${created.items.length} item(s) (${input.reason.replace(/_/g, ' ')}).`,
    href: `/admin-dashboard/returns/${created._id}`,
    data: { returnId: created._id.toString(), orderId },
  });
  return created;
};

const createReturnTx = (
  userId: string,
  orderId: string,
  input: CreateReturnInput,
  returnNumber: string
): Promise<IOrderReturn> =>
  runInTransaction(async (session) => {
    const order = await Order.findOne({ _id: orderId, customer: userId }).session(session);
    if (!order) throw new AppError('Order not found', 404);
    if (order.status !== 'delivered') {
      throw new AppError('Returns can only be requested for delivered orders', 409);
    }
    const deadline = new Date((order.deliveredAt ?? order.updatedAt).getTime() + ENV.RETURN_WINDOW_DAYS * 86_400_000);
    if (new Date() > deadline) {
      throw new AppError(`The ${ENV.RETURN_WINDOW_DAYS}-day return window for this order has closed`, 409);
    }

    const held = await heldQuantities(order._id, session);
    // Spread the order-level discount proportionally over items, plus VAT that was added on top.
    const vatOnTop = order.vat && !order.vat.included ? 1 + (order.vat.rate || 0) / 100 : 1;
    const factor = (order.subtotal > 0 ? (order.subtotal - order.discount) / order.subtotal : 1) * vatOnTop;
    const merged = new Map<string, number>();
    for (const i of input.items) merged.set(i.orderItemId, (merged.get(i.orderItemId) ?? 0) + i.quantity);

    const items = [...merged.entries()].map(([orderItemId, quantity]) => {
      const item = order.items.id(orderItemId);
      if (!item) throw new AppError(`Order item ${orderItemId} not found in this order`, 400);
      const available = item.quantity - (held.get(orderItemId) ?? 0);
      if (quantity > available) {
        throw new AppError(
          `Cannot return ${quantity} × "${item.productName}"; ${Math.max(0, available)} returnable`,
          400
        );
      }
      return {
        orderItemId: item._id,
        product: item.product,
        variationId: item.variationId ?? null,
        productName: item.productName,
        quantity,
        unitPrice: item.unitPrice,
        refundAmount: roundMoney(item.unitPrice * quantity * factor),
      };
    });

    const [created] = await OrderReturn.create(
      [
        {
          returnNumber,
          order: order._id,
          orderNumber: order.orderNumber,
          customer: order.customer,
          items,
          reason: input.reason,
          description: input.description,
          images: input.images,
          status: 'requested',
          refundAmount: roundMoney(items.reduce((s, i) => s + i.refundAmount, 0)),
          history: [{ status: 'requested', note: input.description, by: oid(userId), role: 'user', at: new Date() }],
        },
      ],
      { session }
    );
    return created;
  });

export const listMyReturns = async (
  userId: string,
  q: { page?: number; limit?: number }
): Promise<Paginated<IOrderReturn>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 50);
  const filter = { customer: userId };
  const [items, total] = await Promise.all([
    OrderReturn.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize).select('-adminNote'),
    OrderReturn.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getReturnForViewer = async (
  id: string,
  viewer: { userId: string; isStaff: boolean }
): Promise<IOrderReturn> => {
  const r = await OrderReturn.findById(id);
  if (!r || (!viewer.isStaff && r.customer.toString() !== viewer.userId)) {
    throw new AppError('Return not found', 404);
  }
  if (!viewer.isStaff) r.adminNote = undefined;
  return r;
};

export const cancelMyReturn = async (userId: string, id: string): Promise<IOrderReturn> => {
  const r = await OrderReturn.findOneAndUpdate(
    { _id: id, customer: userId, status: 'requested' },
    {
      $set: { status: 'cancelled' },
      $push: { history: { status: 'cancelled', note: 'Cancelled by customer', by: oid(userId), role: 'user', at: new Date() } },
    },
    { returnDocument: 'after' }
  );
  if (!r) throw new AppError('Only returns awaiting review can be cancelled', 409);
  return r;
};

export const requestRefundForReturn = async (
  userId: string,
  id: string,
  input: RefundRequestInput
): Promise<IOrderReturn> => {
  const r = await OrderReturn.findOneAndUpdate(
    { _id: id, customer: userId, status: { $in: ['requested', 'approved', 'received', 'completed'] } },
    {
      $set: { refundRequested: true, refundPreference: input },
      $push: { history: { status: 'refund_requested', note: input.note, by: oid(userId), role: 'user', at: new Date() } },
    },
    { returnDocument: 'after' }
  );
  if (!r) throw new AppError('Return not found or not eligible for a refund request', 404);
  return r;
};

// ---- Admin ----

export const listReturns = async (q: {
  status?: ReturnStatus[];
  search?: string;
  refundRequested?: boolean;
  page?: number;
  limit?: number;
}): Promise<Paginated<IOrderReturn>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IOrderReturn> = {};
  if (q.status?.length) filter.status = { $in: q.status };
  if (typeof q.refundRequested === 'boolean') filter.refundRequested = q.refundRequested;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ returnNumber: re }, { orderNumber: re }];
  }
  const [items, total] = await Promise.all([
    OrderReturn.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('customer', 'fullName email'),
    OrderReturn.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const updateReturnStatus = async (
  id: string,
  input: UpdateReturnStatusInput,
  actor: Actor
): Promise<IOrderReturn> => {
  let orderReturned: Awaited<ReturnType<typeof transitionOrder>> | null = null;
  const updated = await runInTransaction(async (session) => {
    orderReturned = null;
    const r = await OrderReturn.findById(id).session(session);
    if (!r) throw new AppError('Return not found', 404);
    const from = r.status;
    const to = input.status as ReturnStatus;
    if (!RETURN_STATUS_TRANSITIONS[from].includes(to)) {
      throw new AppError(`Cannot change return status from "${from}" to "${to}"`, 409, {
        allowed: RETURN_STATUS_TRANSITIONS[from],
      });
    }

    const set: Record<string, unknown> = { status: to };
    if (input.note) set.adminNote = input.note;
    const restock = to === 'received' && input.restock && !r.restocked;
    if (restock) set.restocked = true;

    const res = await OrderReturn.findOneAndUpdate(
      { _id: r._id, status: from },
      {
        $set: set,
        $push: { history: { status: to, note: input.note, by: oid(actor.id), role: actor.role, at: new Date() } },
      },
      { returnDocument: 'after', session }
    );
    if (!res) throw new AppError('Return was modified concurrently, please retry', 409);

    if (restock) {
      await releaseStock(
        r.items.map((i) => ({ product: i.product, variationId: i.variationId, quantity: i.quantity })),
        { session, orderId: r.order, actorId: actor.id, type: 'return', reason: `Return ${r.returnNumber} received` }
      );
    }

    // When every unit of the order has been returned, the order becomes "returned".
    if (to === 'completed') {
      const order = await Order.findById(r.order).session(session);
      if (order && order.status === 'delivered') {
        const done = await heldQuantities(order._id, session, ['completed']);
        const allReturned = order.items.every((i) => (done.get(i._id.toString()) ?? 0) >= i.quantity);
        if (allReturned) {
          orderReturned = await transitionOrder(order, 'returned', actor, session, {
            note: `All items returned (${r.returnNumber})`,
            skipShipmentEvent: true,
          });
        }
      }
    }
    return res;
  });

  const order = await Order.findById(updated.order).select('customer customerEmail orderNumber courier');
  if (order) {
    const msgs: Partial<Record<ReturnStatus, [import('../models/notification.model').NotificationType, string, string]>> = {
      approved: ['return_approved', 'Return approved', `Your return ${updated.returnNumber} for order ${order.orderNumber} was approved.`],
      rejected: ['return_rejected', 'Return rejected', `Your return ${updated.returnNumber} for order ${order.orderNumber} was rejected.`],
      received: ['return_received', 'Return received', `We received the items for return ${updated.returnNumber}.`],
      completed: ['return_completed', 'Return completed', `Return ${updated.returnNumber} is complete.`],
    };
    const m = msgs[updated.status];
    if (m) {
      await notify({
        userId: order.customer,
        email: order.customerEmail,
        type: m[0],
        title: m[1],
        message: input.note ? `${m[2]} Note: ${input.note}` : m[2],
        orderId: order._id,
        data: { returnId: updated._id, returnNumber: updated.returnNumber },
      });
    }
    if (orderReturned) await notifyOrderStatus(order, 'returned');
  }
  return updated;
};
