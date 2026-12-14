import { ClientSession, Types } from 'mongoose';
import { Product } from '../models/product.model';
import {
  InventoryHistory,
  IInventoryHistory,
  InventoryAdjustmentType,
} from '../models/inventoryHistory.model';
import { AppError } from '../utils/AppError';

export interface StockAdjustmentInput {
  change: number;
  type?: InventoryAdjustmentType;
  reason?: string;
}

export const adjustStock = async (
  productId: string,
  input: StockAdjustmentInput,
  actorId?: string
): Promise<{ newQuantity: number; history: IInventoryHistory }> => {
  const { change, type = 'adjustment', reason } = input;
  if (!Number.isInteger(change)) {
    throw new AppError('Stock change must be an integer', 400);
  }

  // Atomic adjustment: filter ensures the resulting stock is never negative
  // by requiring stockQuantity >= -change when change is negative.
  const filter: Record<string, unknown> = { _id: productId, isDeleted: false };
  if (change < 0) filter.stockQuantity = { $gte: Math.abs(change) };

  const updated = await Product.findOneAndUpdate(
    filter,
    { $inc: { stockQuantity: change } },
    { returnDocument: 'after' }
  );

  if (!updated) {
    // Disambiguate: does the product exist at all?
    const exists = await Product.exists({ _id: productId, isDeleted: false });
    if (!exists) throw new AppError('Product not found', 404);
    throw new AppError('Insufficient stock for this adjustment', 409);
  }

  const history = await InventoryHistory.create({
    productId: new Types.ObjectId(productId),
    previousQuantity: updated.stockQuantity - change,
    change,
    newQuantity: updated.stockQuantity,
    type,
    reason,
    adjustedBy: actorId ? new Types.ObjectId(actorId) : undefined,
  });

  return { newQuantity: updated.stockQuantity, history };
};

export const getStockHistory = async (
  productId: string,
  page = 1,
  limit = 50
): Promise<{
  items: IInventoryHistory[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> => {
  const pageSize = Math.min(200, Math.max(1, Math.floor(limit)));
  const p = Math.max(1, Math.floor(page));
  const filter = { productId: new Types.ObjectId(productId) };
  const [items, total] = await Promise.all([
    InventoryHistory.find(filter)
      .sort({ createdAt: -1 })
      .skip((p - 1) * pageSize)
      .limit(pageSize)
      .populate('adjustedBy', 'fullName email'),
    InventoryHistory.countDocuments(filter),
  ]);
  return {
    items,
    total,
    page: p,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
};

export const listLowStock = async (
  page = 1,
  limit = 50
): Promise<{
  items: unknown[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> => {
  const pageSize = Math.min(200, Math.max(1, Math.floor(limit)));
  const p = Math.max(1, Math.floor(page));
  const match = {
    isDeleted: false,
    $expr: {
      $and: [
        { $gt: ['$stockQuantity', 0] },
        { $lte: ['$stockQuantity', '$lowStockThreshold'] },
      ],
    },
  };

  const [items, total] = await Promise.all([
    Product.find(match)
      .sort({ stockQuantity: 1 })
      .skip((p - 1) * pageSize)
      .limit(pageSize)
      .select('productName sku stockQuantity lowStockThreshold thumbnail'),
    Product.countDocuments(match),
  ]);

  return {
    items,
    total,
    page: p,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
};

export const listOutOfStock = async (
  page = 1,
  limit = 50
): Promise<{
  items: unknown[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}> => {
  const pageSize = Math.min(200, Math.max(1, Math.floor(limit)));
  const p = Math.max(1, Math.floor(page));
  const match = { isDeleted: false, stockQuantity: 0 };

  const [items, total] = await Promise.all([
    Product.find(match)
      .sort({ updatedAt: -1 })
      .skip((p - 1) * pageSize)
      .limit(pageSize)
      .select('productName sku stockQuantity lowStockThreshold thumbnail'),
    Product.countDocuments(match),
  ]);

  return {
    items,
    total,
    page: p,
    pageSize,
    totalPages: Math.max(1, Math.ceil(total / pageSize)),
  };
};

// ---------------------------------------------------------------------------
// Order stock workflow
// ---------------------------------------------------------------------------

export interface StockLine {
  product: Types.ObjectId | string;
  variationId?: Types.ObjectId | string | null;
  quantity: number;
  productName?: string;
}

interface StockContext {
  session: ClientSession | null;
  orderId: Types.ObjectId;
  actorId?: string | null;
  reason?: string;
}

const lineKey = (l: StockLine): string => `${l.product}:${l.variationId ?? ''}`;

/**
 * Atomically decrements stock for every line. A conditional filter
 * (`stockQuantity >= qty`) makes overselling impossible even under
 * concurrent orders. Throws 409 on the first line that cannot be satisfied.
 *
 * With a session the caller's transaction rolls everything back on failure;
 * without one, lines reserved so far are released before rethrowing.
 */
export const reserveStock = async (
  lines: StockLine[],
  ctx: StockContext
): Promise<void> => {
  // Deterministic order reduces write-conflict churn between concurrent orders.
  const sorted = [...lines].sort((a, b) => lineKey(a).localeCompare(lineKey(b)));
  const reserved: StockLine[] = [];
  const history: Record<string, unknown>[] = [];

  try {
    for (const line of sorted) {
      let newQuantity: number | undefined;
      if (line.variationId) {
        const updated = await Product.findOneAndUpdate(
          {
            _id: line.product,
            isDeleted: false,
            variations: {
              $elemMatch: { _id: line.variationId, stockQuantity: { $gte: line.quantity } },
            },
          },
          { $inc: { 'variations.$.stockQuantity': -line.quantity } },
          { returnDocument: 'after', session: ctx.session }
        );
        newQuantity = updated?.variations.find(
          (v) => v._id?.toString() === line.variationId?.toString()
        )?.stockQuantity;
      } else {
        const updated = await Product.findOneAndUpdate(
          { _id: line.product, isDeleted: false, stockQuantity: { $gte: line.quantity } },
          { $inc: { stockQuantity: -line.quantity } },
          { returnDocument: 'after', session: ctx.session }
        );
        newQuantity = updated?.stockQuantity;
      }

      if (newQuantity === undefined) {
        throw new AppError(
          `Insufficient stock for "${line.productName ?? line.product}"`,
          409,
          [{ productId: String(line.product), variationId: line.variationId ?? null, requested: line.quantity }]
        );
      }
      reserved.push(line);
      history.push({
        productId: line.product,
        variationId: line.variationId ?? null,
        orderId: ctx.orderId,
        previousQuantity: newQuantity + line.quantity,
        change: -line.quantity,
        newQuantity,
        type: 'sale',
        reason: ctx.reason ?? 'Order placed',
        adjustedBy: ctx.actorId ? new Types.ObjectId(ctx.actorId) : undefined,
      });
    }
  } catch (err) {
    if (!ctx.session && reserved.length) {
      await releaseStock(reserved, { ...ctx, type: 'cancellation', reason: 'Rollback: order failed', skipHistory: true });
    }
    throw err;
  }

  if (history.length) {
    await InventoryHistory.insertMany(history, { session: ctx.session ?? undefined });
  }
};

/**
 * Returns stock for every line (cancellation, failed payment, RTO, approved return).
 * Lines whose product/variation no longer exists are skipped.
 */
export const releaseStock = async (
  lines: StockLine[],
  ctx: StockContext & { type: 'cancellation' | 'return'; skipHistory?: boolean }
): Promise<void> => {
  const history: Record<string, unknown>[] = [];
  for (const line of lines) {
    if (line.quantity <= 0) continue;
    let newQuantity: number | undefined;
    if (line.variationId) {
      const updated = await Product.findOneAndUpdate(
        { _id: line.product, 'variations._id': line.variationId },
        { $inc: { 'variations.$.stockQuantity': line.quantity } },
        { returnDocument: 'after', session: ctx.session }
      );
      newQuantity = updated?.variations.find(
        (v) => v._id?.toString() === line.variationId?.toString()
      )?.stockQuantity;
    } else {
      const updated = await Product.findOneAndUpdate(
        { _id: line.product },
        { $inc: { stockQuantity: line.quantity } },
        { returnDocument: 'after', session: ctx.session }
      );
      newQuantity = updated?.stockQuantity;
    }
    if (newQuantity === undefined || ctx.skipHistory) continue;
    history.push({
      productId: line.product,
      variationId: line.variationId ?? null,
      orderId: ctx.orderId,
      previousQuantity: newQuantity - line.quantity,
      change: line.quantity,
      newQuantity,
      type: ctx.type,
      reason: ctx.reason,
      adjustedBy: ctx.actorId ? new Types.ObjectId(ctx.actorId) : undefined,
    });
  }
  if (history.length) {
    await InventoryHistory.insertMany(history, { session: ctx.session ?? undefined });
  }
};
