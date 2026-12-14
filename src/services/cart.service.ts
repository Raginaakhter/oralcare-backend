import { Types } from 'mongoose';
import { Cart, ICart, CART_MAX_ITEMS, CART_MAX_QTY } from '../models/cart.model';
import { Product } from '../models/product.model';
import { AppError } from '../utils/AppError';
import { buildQuote, LineInput, OrderQuote } from './pricing.service';

export interface CartView {
  id: string | null;
  /** Free items added by "free gift" offers (not stored in the cart). */
  gifts: OrderQuote['lines'];
  items: Array<{
    itemId: string;
    productId: string;
    variationId: string | null;
    quantity: number;
    line?: OrderQuote['lines'][number];
    issue?: OrderQuote['issues'][number];
  }>;
  summary: Omit<OrderQuote, 'lines' | 'issues'>;
}

export const getOrCreateCart = async (userId: string): Promise<ICart> => {
  const cart = await Cart.findOneAndUpdate(
    { user: userId },
    { $setOnInsert: { user: userId, items: [] } },
    { returnDocument: 'after', upsert: true }
  );
  return cart!;
};

export const cartToLineInputs = (cart: Pick<ICart, 'items'>): LineInput[] =>
  cart.items.map((i) => ({
    productId: i.product.toString(),
    variationId: i.variationId ? i.variationId.toString() : null,
    quantity: i.quantity,
  }));

/** Cart with live prices, stock issues, and totals. Never throws for bad items. */
export const buildCartView = async (userId: string, cart: ICart | null): Promise<CartView> => {
  const items = cart ? [...cart.items] : [];
  const quote = await buildQuote({
    userId,
    items: cart ? cartToLineInputs(cart) : [],
    strict: false,
  });
  const key = (p: string, v: string | null) => `${p}:${v ?? ''}`;
  const lineMap = new Map(quote.lines.filter((l) => !l.isGift).map((l) => [key(l.productId, l.variationId), l]));
  const issueMap = new Map(quote.issues.map((i) => [key(i.productId, i.variationId), i]));
  const { lines: _l, issues: _i, ...summary } = quote;
  return {
    id: cart ? cart._id.toString() : null,
    gifts: quote.lines.filter((l) => l.isGift),
    items: items.map((i) => {
      const pid = i.product.toString();
      const vid = i.variationId ? i.variationId.toString() : null;
      return {
        itemId: i._id.toString(),
        productId: pid,
        variationId: vid,
        quantity: i.quantity,
        line: lineMap.get(key(pid, vid)),
        issue: issueMap.get(key(pid, vid)),
      };
    }),
    summary,
  };
};

export const getCart = async (userId: string): Promise<CartView> =>
  buildCartView(userId, await Cart.findOne({ user: userId }));

const assertPurchasable = async (
  productId: string,
  variationId: string | null | undefined,
  quantity: number
): Promise<void> => {
  const p = await Product.findOne({
    _id: productId,
    isDeleted: false,
    isActive: true,
    isPublished: true,
  });
  if (!p) throw new AppError('Product not found or unavailable', 404);
  let stock = p.stockQuantity;
  if (p.productType === 'variable' && p.variations.length > 0 && !variationId) {
    throw new AppError('Select a variation for this product', 400);
  }
  if (variationId) {
    const v = p.variations.find((x) => x._id?.toString() === variationId);
    if (!v) throw new AppError('Variation not found', 404);
    stock = v.stockQuantity ?? 0;
  }
  if (stock < quantity) {
    throw new AppError(
      stock <= 0 ? 'Product is out of stock' : `Only ${stock} unit(s) available`,
      409,
      { availableStock: Math.max(0, stock) }
    );
  }
};

export const addCartItem = async (userId: string, input: LineInput): Promise<CartView> => {
  const cart = await getOrCreateCart(userId);
  const existing = cart.items.find(
    (i) =>
      i.product.toString() === input.productId &&
      (i.variationId?.toString() ?? null) === (input.variationId ?? null)
  );
  const newQty = (existing?.quantity ?? 0) + input.quantity;
  if (newQty > CART_MAX_QTY) throw new AppError(`Maximum quantity per item is ${CART_MAX_QTY}`, 400);
  await assertPurchasable(input.productId, input.variationId, newQty);

  if (existing) {
    existing.quantity = newQty;
  } else {
    if (cart.items.length >= CART_MAX_ITEMS) {
      throw new AppError(`Cart cannot hold more than ${CART_MAX_ITEMS} items`, 400);
    }
    cart.items.push({
      product: new Types.ObjectId(input.productId),
      variationId: input.variationId ? new Types.ObjectId(input.variationId) : null,
      quantity: input.quantity,
      addedAt: new Date(),
    });
  }
  await cart.save();
  return buildCartView(userId, cart);
};

export const updateCartItem = async (
  userId: string,
  itemId: string,
  quantity: number
): Promise<CartView> => {
  const cart = await Cart.findOne({ user: userId });
  const item = cart?.items.id(itemId);
  if (!cart || !item) throw new AppError('Cart item not found', 404);
  await assertPurchasable(item.product.toString(), item.variationId?.toString() ?? null, quantity);
  item.quantity = quantity;
  await cart.save();
  return buildCartView(userId, cart);
};

export const removeCartItem = async (userId: string, itemId: string): Promise<CartView> => {
  const cart = await Cart.findOne({ user: userId });
  const item = cart?.items.id(itemId);
  if (!cart || !item) throw new AppError('Cart item not found', 404);
  item.deleteOne();
  await cart.save();
  return buildCartView(userId, cart);
};

export const clearCart = async (userId: string): Promise<void> => {
  await Cart.updateOne({ user: userId }, { $set: { items: [] } });
};
