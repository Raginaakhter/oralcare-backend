import { ClientSession, Types } from 'mongoose';
import { Product, IProduct } from '../models/product.model';
import { AppError } from '../utils/AppError';
import { roundMoney } from '../utils/orderNumbers';
import { ENV } from '../config/env';
import {
  findShippingMethod,
  SHIPPING_METHODS,
  ShippingMethodDef,
} from '../config/order.config';
import { evaluateCoupon } from './coupon.service';

export interface LineInput {
  productId: string;
  variationId?: string | null;
  quantity: number;
}

export interface PricedLine {
  productId: string;
  variationId: string | null;
  productName: string;
  sku: string;
  slug: string;
  thumbnail?: string;
  variationAttributes?: Record<string, string>;
  unitPrice: number;
  regularPrice: number;
  quantity: number;
  lineTotal: number;
  availableStock: number;
  categoryIds: string[];
}

export type LineIssueCode =
  | 'not_found'
  | 'unavailable'
  | 'variation_required'
  | 'variation_not_found'
  | 'insufficient_stock';

export interface LineIssue {
  productId: string;
  variationId: string | null;
  code: LineIssueCode;
  message: string;
  availableStock?: number;
  requested?: number;
}

const effectivePrice = (p: IProduct): number =>
  typeof p.salePrice === 'number' && p.salePrice > 0 ? p.salePrice : p.regularPrice;

const mapToObject = (m: unknown): Record<string, string> | undefined => {
  if (!m) return undefined;
  if (m instanceof Map) return Object.fromEntries(m as Map<string, string>);
  return m as Record<string, string>;
};

/** Merges duplicate product/variation lines. */
const mergeLines = (inputs: LineInput[]): LineInput[] => {
  const map = new Map<string, LineInput>();
  for (const l of inputs) {
    const key = `${l.productId}:${l.variationId ?? ''}`;
    const prev = map.get(key);
    if (prev) prev.quantity += l.quantity;
    else map.set(key, { ...l, variationId: l.variationId ?? null });
  }
  return [...map.values()];
};

/**
 * Resolves line items against the database. Prices always come from the
 * product document — never from the client.
 *
 * strict=true throws on any issue (order placement); strict=false returns
 * issues alongside the lines that are fine (cart / checkout preview).
 */
export const priceLines = async (
  inputs: LineInput[],
  opts: { session?: ClientSession | null; strict: boolean }
): Promise<{ lines: PricedLine[]; issues: LineIssue[] }> => {
  const merged = mergeLines(inputs);
  const ids = [...new Set(merged.map((l) => l.productId))].map((id) => new Types.ObjectId(id));
  const products = await Product.find({ _id: { $in: ids } }).session(opts.session ?? null);
  const byId = new Map(products.map((p) => [p._id.toString(), p]));

  const lines: PricedLine[] = [];
  const issues: LineIssue[] = [];

  for (const input of merged) {
    const base = { productId: input.productId, variationId: input.variationId ?? null };
    const p = byId.get(input.productId);
    if (!p) {
      issues.push({ ...base, code: 'not_found', message: 'Product not found' });
      continue;
    }
    if (p.isDeleted || !p.isActive || !p.isPublished) {
      issues.push({ ...base, code: 'unavailable', message: `"${p.productName}" is no longer available` });
      continue;
    }

    let unitPrice = effectivePrice(p);
    let available = p.stockQuantity;
    let sku = p.sku;
    let variationAttributes: Record<string, string> | undefined;
    let thumbnail = p.thumbnail ?? p.images[0]?.url;

    if (p.productType === 'variable' && p.variations.length > 0 && !input.variationId) {
      issues.push({ ...base, code: 'variation_required', message: `Select a variation for "${p.productName}"` });
      continue;
    }
    if (input.variationId) {
      const v = p.variations.find((x) => x._id?.toString() === input.variationId);
      if (!v) {
        issues.push({ ...base, code: 'variation_not_found', message: `Variation not found for "${p.productName}"` });
        continue;
      }
      if (typeof v.price === 'number' && v.price > 0) unitPrice = v.price;
      available = v.stockQuantity ?? 0;
      sku = v.sku || p.sku;
      variationAttributes = mapToObject(v.attributes);
      thumbnail = v.image || thumbnail;
    }

    if (available < input.quantity) {
      issues.push({
        ...base,
        code: 'insufficient_stock',
        message:
          available <= 0
            ? `"${p.productName}" is out of stock`
            : `Only ${available} unit(s) of "${p.productName}" available`,
        availableStock: Math.max(0, available),
        requested: input.quantity,
      });
      continue;
    }

    lines.push({
      ...base,
      productName: p.productName,
      sku,
      slug: p.slug,
      thumbnail,
      variationAttributes,
      unitPrice: roundMoney(unitPrice),
      regularPrice: roundMoney(p.regularPrice),
      quantity: input.quantity,
      lineTotal: roundMoney(unitPrice * input.quantity),
      availableStock: available,
      categoryIds: [p.category, p.subCategory].filter(Boolean).map(String),
    });
  }

  if (opts.strict && issues.length) {
    const onlyStock = issues.every((i) => i.code === 'insufficient_stock');
    throw new AppError(
      onlyStock ? 'Insufficient stock for one or more items' : 'One or more products are unavailable',
      onlyStock ? 409 : 400,
      issues
    );
  }
  return { lines, issues };
};

export interface ShippingQuote {
  method: string;
  name: string;
  charge: number;
  baseCharge: number;
  freeShippingApplied: boolean;
  estimatedDays: { min: number; max: number };
}

export const quoteShipping = (methodCode: string, discountedSubtotal: number): ShippingQuote => {
  const method: ShippingMethodDef | undefined = findShippingMethod(methodCode);
  if (!method) {
    throw new AppError('Invalid shipping method', 400, {
      allowed: SHIPPING_METHODS.map((m) => m.code),
    });
  }
  const free =
    ENV.FREE_SHIPPING_THRESHOLD > 0 && discountedSubtotal >= ENV.FREE_SHIPPING_THRESHOLD;
  return {
    method: method.code,
    name: method.name,
    charge: free ? 0 : method.charge,
    baseCharge: method.charge,
    freeShippingApplied: free,
    estimatedDays: method.estimatedDays,
  };
};

export interface OrderQuote {
  lines: PricedLine[];
  issues: LineIssue[];
  itemCount: number;
  totalQuantity: number;
  subtotal: number;
  discount: number;
  coupon: null | {
    couponId: Types.ObjectId;
    code: string;
    discountType: 'percentage' | 'fixed';
    discountValue: number;
    discountAmount: number;
  };
  couponError?: string;
  shipping: ShippingQuote | null;
  grandTotal: number;
  currency: string;
}

/**
 * Computes the full price breakdown. In strict mode any problem throws
 * (including an invalid coupon); otherwise problems are reported in the result.
 */
export const buildQuote = async (opts: {
  userId: string;
  items: LineInput[];
  couponCode?: string;
  shippingMethod?: string;
  session?: ClientSession | null;
  strict: boolean;
}): Promise<OrderQuote> => {
  const { lines, issues } = await priceLines(opts.items, {
    session: opts.session,
    strict: opts.strict,
  });
  const subtotal = roundMoney(lines.reduce((s, l) => s + l.lineTotal, 0));

  let discount = 0;
  let coupon: OrderQuote['coupon'] = null;
  let couponError: string | undefined;
  if (opts.couponCode && lines.length) {
    try {
      const ev = await evaluateCoupon(
        opts.couponCode,
        opts.userId,
        lines.map((l) => ({ productId: l.productId, categoryIds: l.categoryIds, lineTotal: l.lineTotal })),
        opts.session ?? null
      );
      discount = ev.discountAmount;
      coupon = {
        couponId: ev.coupon._id,
        code: ev.coupon.code,
        discountType: ev.coupon.discountType,
        discountValue: ev.coupon.discountValue,
        discountAmount: ev.discountAmount,
      };
    } catch (err) {
      if (opts.strict) throw err;
      couponError = err instanceof Error ? err.message : 'Invalid coupon';
    }
  }

  const shipping = opts.shippingMethod
    ? quoteShipping(opts.shippingMethod, subtotal - discount)
    : null;
  const grandTotal = roundMoney(subtotal - discount + (shipping?.charge ?? 0));

  return {
    lines,
    issues,
    itemCount: lines.length,
    totalQuantity: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal,
    discount,
    coupon,
    ...(couponError ? { couponError } : {}),
    shipping,
    grandTotal,
    currency: ENV.CURRENCY,
  };
};
