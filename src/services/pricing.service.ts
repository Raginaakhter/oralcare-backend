import { ClientSession, Types } from 'mongoose';
import { Product, IProduct } from '../models/product.model';
import { AppError } from '../utils/AppError';
import { roundMoney } from '../utils/orderNumbers';
import { ENV } from '../config/env';
import type { PaymentMethod } from '../config/order.config';
import { evaluateCoupon } from './coupon.service';
import {
  evaluatePromotions,
  liveFlashSalesFor,
  EMPTY_PROMOTIONS,
  AppliedOffer,
  AppliedCombo,
} from './promotionEngine.service';
import { getShippingSettings, getCodSettings, getCheckoutSettings } from './settings.service';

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
  lowStockThreshold: number;
  categoryIds: string[];
  brandId: string | null;
  /** Product cost price (for profit reports); null when not set. */
  unitCost: number | null;
  /** Product weight in kg (0 when not set). */
  unitWeight: number;
  /** Set when the unit price comes from a live flash sale. */
  flashSaleId?: string | null;
  flashSaleName?: string;
  /** Free item added by a "free gift" offer. */
  isGift?: boolean;
  giftOfferId?: string;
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

/** Key for `priceOverrides`: "<productId>:<variationId or empty>". */
export const priceKey = (productId: string, variationId?: string | null): string =>
  `${productId}:${variationId ?? ''}`;

/**
 * Resolves line items against the database. Prices always come from the
 * product document (or a live flash sale, or a server-side override such as a
 * pre-order price) — never from the client.
 *
 * strict=true throws on any issue (order placement); strict=false returns
 * issues alongside the lines that are fine (cart / checkout preview).
 */
export const priceLines = async (
  inputs: LineInput[],
  opts: {
    session?: ClientSession | null;
    strict: boolean;
    priceOverrides?: Record<string, number>;
    noPromotions?: boolean;
  }
): Promise<{ lines: PricedLine[]; issues: LineIssue[] }> => {
  const merged = mergeLines(inputs);
  const ids = [...new Set(merged.map((l) => l.productId))];
  // Sequential: operations sharing a transaction session must not run in parallel.
  const products = await Product.find({ _id: { $in: ids.map((id) => new Types.ObjectId(id)) } }).session(
    opts.session ?? null
  );
  const flash = opts.noPromotions ? new Map() : await liveFlashSalesFor(ids, opts.session ?? null);
  const byId = new Map(products.map((p) => [p._id.toString(), p]));
  // Units already priced at a flash-sale price in this cart, per sale.
  const flashUsed = new Map<string, number>();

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
    let regular = p.regularPrice;
    // Flash-sale prices are worked out from this (a variation's own price when it has one).
    let flashBase = p.regularPrice;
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
      if (typeof v.price === 'number' && v.price > 0) {
        unitPrice = v.price;
        regular = Math.max(regular, v.price);
        flashBase = v.price;
      }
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

    let flashSaleId: string | null = null;
    let flashSaleName: string | undefined;
    const override = opts.priceOverrides?.[priceKey(input.productId, input.variationId)];
    if (typeof override === 'number') {
      unitPrice = override;
    } else {
      const sale = flash.get(input.productId);
      // The whole line must fit in what is left of the sale's unit cap.
      if (sale && (flashUsed.get(sale.id) ?? 0) + input.quantity <= sale.remaining) {
        const salePrice = roundMoney(flashBase * (1 - sale.discountPercent / 100));
        if (salePrice < unitPrice) {
          unitPrice = salePrice;
          flashSaleId = sale.id;
          flashSaleName = sale.name;
          flashUsed.set(sale.id, (flashUsed.get(sale.id) ?? 0) + input.quantity);
        }
      }
    }

    lines.push({
      ...base,
      productName: p.productName,
      sku,
      slug: p.slug,
      thumbnail,
      variationAttributes,
      unitPrice: roundMoney(unitPrice),
      regularPrice: roundMoney(regular),
      quantity: input.quantity,
      lineTotal: roundMoney(unitPrice * input.quantity),
      availableStock: available,
      lowStockThreshold: p.lowStockThreshold ?? 0,
      categoryIds: [p.category, p.subCategory].filter(Boolean).map(String),
      brandId: p.brand ? p.brand.toString() : null,
      unitCost: typeof p.costPrice === 'number' ? p.costPrice : null,
      unitWeight: typeof p.weight === 'number' ? p.weight : 0,
      ...(flashSaleId ? { flashSaleId, flashSaleName } : {}),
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

/** Free-gift lines (price 0). Gifts that are out of stock are silently skipped. */
const priceGiftLines = async (
  gifts: { offerId: Types.ObjectId; productId: string; quantity: number }[],
  paid: PricedLine[],
  session: ClientSession | null
): Promise<PricedLine[]> => {
  if (!gifts.length) return [];
  const { lines } = await priceLines(
    gifts.map((g) => ({ productId: g.productId, quantity: g.quantity })),
    { session, strict: false, noPromotions: true }
  );
  return lines
    .filter((l) => {
      // The gift must fit in stock next to the same product bought in this cart.
      const bought = paid.filter((p) => p.productId === l.productId && !p.variationId).reduce((s, p) => s + p.quantity, 0);
      return l.availableStock >= bought + l.quantity;
    })
    .map((l) => ({
      ...l,
      unitPrice: 0,
      lineTotal: 0,
      isGift: true,
      giftOfferId: gifts.find((g) => g.productId === l.productId)?.offerId.toString(),
    }));
};

// ---------------------------------------------------------------------------
// Delivery charge
// ---------------------------------------------------------------------------

export interface ShippingQuote {
  method: string;
  name: string;
  /** Everything the customer pays for delivery (incl. weight and COD charges). */
  charge: number;
  /** Zone (or district override) base charge. */
  baseCharge: number;
  weightCharge: number;
  codCharge: number;
  weightKg: number;
  districtOverride: string | null;
  freeShippingApplied: boolean;
  freeShippingReason: 'threshold' | 'offer' | null;
  estimatedDays: { min: number; max: number };
}

export interface ShippingQuoteInput {
  methodCode: string;
  /** Order value after discounts. */
  discountedSubtotal: number;
  weightKg?: number;
  /** Shipping district (or city) — used for district overrides. */
  district?: string | null;
  paymentMethod?: PaymentMethod | null;
  freeShippingOffer?: boolean;
}

export const quoteShipping = async (input: ShippingQuoteInput): Promise<ShippingQuote> => {
  const settings = await getShippingSettings();
  const zone = settings.zones.find((z) => z.code === input.methodCode && z.isActive);
  if (!zone) {
    throw new AppError('Invalid shipping method', 400, {
      allowed: settings.zones.filter((z) => z.isActive).map((z) => z.code),
    });
  }
  if (input.paymentMethod === 'cod') {
    const cod = await getCodSettings();
    if (!cod.enabled) throw new AppError('Cash on delivery is currently not available', 400);
    if (!zone.codAvailable) throw new AppError(`Cash on delivery is not available for ${zone.name}`, 400);
  }

  const districtName = input.district?.trim().toLowerCase();
  const override = districtName
    ? settings.districtOverrides.find((d) => d.district.trim().toLowerCase() === districtName)
    : undefined;
  const baseCharge = override ? override.charge : zone.charge;
  const weightKg = roundMoney(Math.max(0, input.weightKg ?? 0));
  const extraKg = Math.max(0, weightKg - settings.includedWeightKg);
  const weightCharge = zone.perKg > 0 ? roundMoney(Math.ceil(extraKg) * zone.perKg) : 0;

  let codCharge = 0;
  if (input.paymentMethod === 'cod') {
    const cod = await getCodSettings();
    codCharge = Math.round((Math.max(0, input.discountedSubtotal) * settings.codChargePercent) / 100) + (cod.extraCharge || 0);
  }

  const threshold = settings.freeShippingThreshold;
  const byThreshold = threshold > 0 && input.discountedSubtotal >= threshold;
  const free = byThreshold || !!input.freeShippingOffer;
  return {
    method: zone.code,
    name: zone.name,
    charge: free ? 0 : roundMoney(baseCharge + weightCharge + codCharge),
    baseCharge,
    weightCharge,
    codCharge,
    weightKg,
    districtOverride: override ? override.district : null,
    freeShippingApplied: free,
    freeShippingReason: byThreshold ? 'threshold' : free ? 'offer' : null,
    estimatedDays: zone.estimatedDays,
  };
};

/** Current total weight (kg) of order items, from product data. */
export const itemsWeightKg = async (items: { product: Types.ObjectId | string; quantity: number }[]): Promise<number> => {
  const products = await Product.find({ _id: { $in: items.map((i) => i.product) } }).select('weight').lean();
  const w = new Map(products.map((p) => [p._id.toString(), p.weight ?? 0]));
  return roundMoney(items.reduce((s, i) => s + (w.get(i.product.toString()) ?? 0) * i.quantity, 0));
};

// ---------------------------------------------------------------------------
// VAT
// ---------------------------------------------------------------------------

export interface VatQuote {
  /** Percent; 0 when VAT is off. */
  rate: number;
  /** true: VAT is already inside the prices; false: it is added on top. */
  included: boolean;
  amount: number;
}

/**
 * VAT on the whole invoice (goods after discounts + delivery). With prices
 * that include VAT the amount is the part already inside the total;
 * otherwise it is added to the total.
 */
export const computeVat = (
  taxable: number,
  settings?: { enabled?: boolean; rate?: number; pricesIncludeVat?: boolean } | null
): VatQuote => {
  const rate = settings?.enabled ? Math.max(0, settings.rate || 0) : 0;
  const included = settings?.pricesIncludeVat !== false;
  const base = Math.max(0, taxable);
  const amount = rate <= 0 ? 0 : roundMoney(included ? (base * rate) / (100 + rate) : (base * rate) / 100);
  return { rate, included, amount };
};

/** Settings shape for an order's stored VAT, so re-pricing keeps the rate it was placed with. */
export const vatSettingsOf = (vat?: { rate: number; included: boolean } | null) =>
  vat ? { enabled: vat.rate > 0, rate: vat.rate, pricesIncludeVat: vat.included } : null;

/** Grand total from its parts. */
export const totalWithVat = (goodsAfterDiscount: number, shipping: number, vat: VatQuote): number =>
  roundMoney(goodsAfterDiscount + shipping + (vat.included ? 0 : vat.amount));

// ---------------------------------------------------------------------------
// Full quote
// ---------------------------------------------------------------------------

export interface OrderQuote {
  lines: PricedLine[];
  issues: LineIssue[];
  itemCount: number;
  totalQuantity: number;
  subtotal: number;
  /** Total of every discount below (never more than the subtotal). */
  discount: number;
  couponDiscount: number;
  offerDiscount: number;
  comboDiscount: number;
  coupon: null | {
    couponId: Types.ObjectId;
    code: string;
    discountType: 'percentage' | 'fixed';
    discountValue: number;
    discountAmount: number;
  };
  couponError?: string;
  appliedOffers: AppliedOffer[];
  appliedCombos: AppliedCombo[];
  shipping: ShippingQuote | null;
  shippingError?: string;
  totalWeightKg: number;
  vat: VatQuote;
  grandTotal: number;
  /** Store minimum order value (0 = none) and whether this order meets it. */
  minOrderAmount: number;
  meetsMinimumOrder: boolean;
  /** Problem with the chosen payment method (e.g. COD limit). */
  paymentError?: string;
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
  paymentMethod?: PaymentMethod;
  district?: string | null;
  session?: ClientSession | null;
  strict: boolean;
  priceOverrides?: Record<string, number>;
  noPromotions?: boolean;
}): Promise<OrderQuote> => {
  const session = opts.session ?? null;
  const { lines: paidLines, issues } = await priceLines(opts.items, {
    session,
    strict: opts.strict,
    priceOverrides: opts.priceOverrides,
    noPromotions: opts.noPromotions,
  });
  const subtotal = roundMoney(paidLines.reduce((s, l) => s + l.lineTotal, 0));

  const promos =
    opts.noPromotions || !paidLines.length
      ? { ...EMPTY_PROMOTIONS }
      : await evaluatePromotions(paidLines, subtotal, session);
  const giftLines = await priceGiftLines(promos.gifts, paidLines, session);
  const lines = [...paidLines, ...giftLines];

  let couponDiscount = 0;
  let coupon: OrderQuote['coupon'] = null;
  let couponError: string | undefined;
  if (opts.couponCode && paidLines.length) {
    try {
      const ev = await evaluateCoupon(
        opts.couponCode,
        opts.userId,
        paidLines.map((l) => ({ productId: l.productId, categoryIds: l.categoryIds, lineTotal: l.lineTotal })),
        session
      );
      couponDiscount = ev.discountAmount;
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

  const discount = roundMoney(Math.min(subtotal, couponDiscount + promos.offerDiscount + promos.comboDiscount));
  const totalWeightKg = roundMoney(lines.reduce((s, l) => s + l.unitWeight * l.quantity, 0));

  let shipping: ShippingQuote | null = null;
  let shippingError: string | undefined;
  if (opts.shippingMethod) {
    try {
      shipping = await quoteShipping({
        methodCode: opts.shippingMethod,
        discountedSubtotal: subtotal - discount,
        weightKg: totalWeightKg,
        district: opts.district,
        paymentMethod: opts.paymentMethod,
        freeShippingOffer: promos.freeShipping,
      });
    } catch (err) {
      if (opts.strict) throw err;
      shippingError = err instanceof Error ? err.message : 'Shipping unavailable';
    }
  }
  const { minOrderAmount, vat: vatSettings } = await getCheckoutSettings();
  const shippingCharge = shipping?.charge ?? 0;
  const vat = computeVat(subtotal - discount + shippingCharge, vatSettings);
  const grandTotal = totalWithVat(subtotal - discount, shippingCharge, vat);

  const meetsMinimumOrder = !minOrderAmount || subtotal - discount >= minOrderAmount;
  if (opts.strict && paidLines.length && !meetsMinimumOrder) {
    throw new AppError(`The minimum order amount is ${ENV.CURRENCY} ${minOrderAmount}`, 400, { minOrderAmount });
  }

  let paymentError: string | undefined;
  if (opts.paymentMethod === 'cod') {
    const cod = await getCodSettings();
    if (cod.maxOrderValue !== null && cod.maxOrderValue !== undefined && cod.maxOrderValue > 0 && grandTotal > cod.maxOrderValue) {
      paymentError = `Cash on delivery is available for orders up to ${ENV.CURRENCY} ${cod.maxOrderValue}`;
      if (opts.strict) throw new AppError(paymentError, 400, { maxOrderValue: cod.maxOrderValue });
    }
  }

  return {
    lines,
    issues,
    itemCount: lines.length,
    totalQuantity: lines.reduce((s, l) => s + l.quantity, 0),
    subtotal,
    discount,
    couponDiscount: roundMoney(couponDiscount),
    offerDiscount: promos.offerDiscount,
    comboDiscount: promos.comboDiscount,
    coupon,
    ...(couponError ? { couponError } : {}),
    appliedOffers: promos.appliedOffers,
    appliedCombos: promos.appliedCombos,
    shipping,
    ...(shippingError ? { shippingError } : {}),
    totalWeightKg,
    vat,
    grandTotal,
    minOrderAmount: minOrderAmount || 0,
    meetsMinimumOrder,
    ...(paymentError ? { paymentError } : {}),
    currency: ENV.CURRENCY,
  };
};
