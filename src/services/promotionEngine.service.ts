import { ClientSession, Types } from 'mongoose';
import {
  Offer,
  IOffer,
  Combo,
  ICombo,
  FlashSale,
  IFlashSale,
  liveFilter,
} from '../models/promotion.models';
import { AppError } from '../utils/AppError';
import { roundMoney } from '../utils/orderNumbers';

/** What the engine needs to know about a priced cart line. */
export interface PromoLine {
  productId: string;
  variationId: string | null;
  categoryIds: string[];
  brandId: string | null;
  unitPrice: number;
  quantity: number;
  flashSaleId?: string | null;
}

export interface AppliedOffer {
  offerId: Types.ObjectId;
  title: string;
  type: IOffer['type'];
  discountAmount: number;
}

export interface AppliedCombo {
  comboId: Types.ObjectId;
  name: string;
  quantity: number;
  discountAmount: number;
}

export interface GiftGrant {
  offerId: Types.ObjectId;
  productId: string;
  quantity: number;
}

export interface PromotionResult {
  offerDiscount: number;
  comboDiscount: number;
  appliedOffers: AppliedOffer[];
  appliedCombos: AppliedCombo[];
  freeShipping: boolean;
  gifts: GiftGrant[];
}

export const EMPTY_PROMOTIONS: PromotionResult = {
  offerDiscount: 0,
  comboDiscount: 0,
  appliedOffers: [],
  appliedCombos: [],
  freeShipping: false,
  gifts: [],
};

// ---------------------------------------------------------------------------
// Flash sales (per-unit price)
// ---------------------------------------------------------------------------

export interface LiveFlashSale {
  id: string;
  name: string;
  discountPercent: number;
  /** Units still available at the sale price; Infinity when uncapped. */
  remaining: number;
}

/** Best live flash sale for each product id. */
export const liveFlashSalesFor = async (
  productIds: string[],
  session: ClientSession | null = null
): Promise<Map<string, LiveFlashSale>> => {
  const out = new Map<string, LiveFlashSale>();
  if (!productIds.length) return out;
  const sales = await FlashSale.find({
    ...liveFilter(),
    products: { $in: productIds.map((id) => new Types.ObjectId(id)) },
  })
    .select('name discountPercent products stockCap sold')
    .session(session)
    .lean<Pick<IFlashSale, '_id' | 'name' | 'discountPercent' | 'products' | 'stockCap' | 'sold'>[]>();
  for (const s of sales) {
    const remaining = s.stockCap > 0 ? Math.max(0, s.stockCap - s.sold) : Infinity;
    if (remaining <= 0) continue;
    for (const p of s.products) {
      const key = p.toString();
      const prev = out.get(key);
      if (!prev || prev.discountPercent < s.discountPercent) {
        out.set(key, { id: s._id.toString(), name: s.name, discountPercent: s.discountPercent, remaining });
      }
    }
  }
  return out;
};

// ---------------------------------------------------------------------------
// Offers & combos (cart level)
// ---------------------------------------------------------------------------

const lineKey = (l: { productId: string; variationId: string | null }) => `${l.productId}:${l.variationId ?? ''}`;

const matchesScope = (offer: Pick<IOffer, 'appliesTo' | 'products' | 'categories' | 'brands'>, l: PromoLine): boolean => {
  switch (offer.appliesTo) {
    case 'products':
      return offer.products.some((p) => p.toString() === l.productId);
    case 'categories':
      return offer.categories.some((c) => l.categoryIds.includes(c.toString()));
    case 'brands':
      return !!l.brandId && offer.brands.some((b) => b.toString() === l.brandId);
    default:
      return true;
  }
};

/**
 * Applies combos first (each bundle consumes its items), then picks the single
 * best discount offer (percent / flat / buy-x-get-y) on what is left. Free
 * shipping and free gift offers apply on top. Items already at a flash-sale
 * price are not discounted again by combos or offers.
 */
export const evaluatePromotions = async (
  lines: PromoLine[],
  subtotal: number,
  session: ClientSession | null = null
): Promise<PromotionResult> => {
  if (!lines.length) return { ...EMPTY_PROMOTIONS };
  // Sequential: operations sharing a transaction session must not run in parallel.
  const combos = await Combo.find(liveFilter()).sort({ displayOrder: 1 }).session(session).lean<ICombo[]>();
  const offers = await Offer.find(liveFilter()).session(session).lean<IOffer[]>();

  // Units still free to take part in a promotion, per line.
  const remaining = new Map(lines.map((l) => [lineKey(l), l.flashSaleId ? 0 : l.quantity]));

  // ---- Combos ----
  const appliedCombos: AppliedCombo[] = [];
  let comboDiscount = 0;
  for (const combo of combos) {
    const stockLeft = combo.stock === null || combo.stock === undefined ? Infinity : combo.stock - combo.sold;
    let made = 0;
    let saved = 0;
    while (made < stockLeft) {
      const taken: { key: string; qty: number; price: number }[] = [];
      let complete = true;
      for (const item of combo.items) {
        let need = item.quantity;
        for (const l of lines) {
          if (need <= 0) break;
          if (l.productId !== item.product.toString()) continue;
          if (item.variationId && l.variationId !== item.variationId.toString()) continue;
          const key = lineKey(l);
          const free = (remaining.get(key) ?? 0) - taken.filter((t) => t.key === key).reduce((s, t) => s + t.qty, 0);
          const use = Math.min(free, need);
          if (use > 0) {
            taken.push({ key, qty: use, price: l.unitPrice });
            need -= use;
          }
        }
        if (need > 0) {
          complete = false;
          break;
        }
      }
      if (!complete) break;
      const value = taken.reduce((s, t) => s + t.qty * t.price, 0);
      const saving = roundMoney(value - combo.price);
      if (saving <= 0) break;
      for (const t of taken) remaining.set(t.key, (remaining.get(t.key) ?? 0) - t.qty);
      made += 1;
      saved += saving;
    }
    if (made > 0) {
      appliedCombos.push({ comboId: combo._id, name: combo.name, quantity: made, discountAmount: roundMoney(saved) });
      comboDiscount += saved;
    }
  }

  // ---- Offers ----
  let best: AppliedOffer | null = null;
  const extras: AppliedOffer[] = [];
  const gifts: GiftGrant[] = [];
  let freeShipping = false;

  for (const offer of offers) {
    if (subtotal < (offer.minOrderAmount ?? 0)) continue;
    const eligible = lines.filter((l) => matchesScope(offer, l));
    if (!eligible.length) continue;
    const eligibleValue = eligible.reduce((s, l) => s + (remaining.get(lineKey(l)) ?? 0) * l.unitPrice, 0);

    let amount = 0;
    switch (offer.type) {
      case 'percent':
        amount = (eligibleValue * offer.value) / 100;
        break;
      case 'flat':
        amount = Math.min(offer.value, eligibleValue);
        break;
      case 'bogo': {
        const group = offer.buyQuantity + offer.getQuantity;
        for (const l of eligible) {
          const units = remaining.get(lineKey(l)) ?? 0;
          amount += Math.floor(units / group) * offer.getQuantity * l.unitPrice;
        }
        break;
      }
      case 'free_shipping':
        freeShipping = true;
        extras.push({ offerId: offer._id, title: offer.title, type: offer.type, discountAmount: 0 });
        continue;
      case 'free_gift':
        if (offer.giftProduct) {
          gifts.push({ offerId: offer._id, productId: offer.giftProduct.toString(), quantity: offer.giftQuantity || 1 });
          extras.push({ offerId: offer._id, title: offer.title, type: offer.type, discountAmount: 0 });
        }
        continue;
    }
    if (offer.maxDiscountAmount && offer.maxDiscountAmount > 0) amount = Math.min(amount, offer.maxDiscountAmount);
    amount = roundMoney(Math.max(0, amount));
    if (amount > 0 && (!best || amount > best.discountAmount)) {
      best = { offerId: offer._id, title: offer.title, type: offer.type, discountAmount: amount };
    }
  }

  return {
    offerDiscount: best?.discountAmount ?? 0,
    comboDiscount: roundMoney(comboDiscount),
    appliedOffers: [...(best ? [best] : []), ...extras],
    appliedCombos,
    freeShipping,
    gifts,
  };
};

// ---------------------------------------------------------------------------
// Usage bookkeeping at order placement (inside the order transaction)
// and its reversal when the order is cancelled, fails or comes back
// ---------------------------------------------------------------------------

/** Counter minus `by`, never below zero. */
const dec = (field: string, by: number, round = false) => {
  const v: unknown = { $subtract: [`$${field}`, by] };
  return { $max: [0, round ? { $round: [v, 2] } : v] };
};

/**
 * Gives back what recordPromotionUsage() took for an order: combo stock,
 * flash-sale units / revenue and offer usage. Call once per order (the caller
 * guards with `promotionsReleased`).
 */
export const releasePromotionUsage = async (
  order: {
    appliedOffers?: { offerId: Types.ObjectId; discountAmount: number }[];
    appliedCombos?: { comboId: Types.ObjectId; quantity: number }[];
    items: { flashSale?: Types.ObjectId | null; quantity: number; lineTotal: number }[];
  },
  session: ClientSession | null
): Promise<void> => {
  // The updates below are aggregation pipelines (they clamp counters at 0),
  // which Mongoose 9 only runs when `updatePipeline` is set explicitly.
  const opts = { session: session ?? undefined, updatePipeline: true };
  for (const o of order.appliedOffers ?? []) {
    if (!o.offerId) continue;
    await Offer.updateOne(
      { _id: o.offerId },
      [{ $set: { usageCount: dec('usageCount', 1), totalDiscount: dec('totalDiscount', o.discountAmount || 0, true) } }],
      opts
    );
  }
  for (const c of order.appliedCombos ?? []) {
    if (!c.comboId) continue;
    await Combo.updateOne({ _id: c.comboId }, [{ $set: { sold: dec('sold', c.quantity) } }], opts);
  }
  const bySale = new Map<string, { qty: number; revenue: number }>();
  for (const i of order.items) {
    if (!i.flashSale) continue;
    const k = i.flashSale.toString();
    const prev = bySale.get(k) ?? { qty: 0, revenue: 0 };
    bySale.set(k, { qty: prev.qty + i.quantity, revenue: prev.revenue + i.lineTotal });
  }
  for (const [id, v] of bySale) {
    await FlashSale.updateOne(
      { _id: id },
      [{ $set: { sold: dec('sold', v.qty), revenue: dec('revenue', roundMoney(v.revenue), true), orderCount: dec('orderCount', 1) } }],
      opts
    );
  }
};

export const recordPromotionUsage = async (
  input: {
    appliedOffers: AppliedOffer[];
    appliedCombos: AppliedCombo[];
    flashLines: { flashSaleId: string; quantity: number; lineTotal: number }[];
  },
  session: ClientSession | null
): Promise<void> => {
  for (const o of input.appliedOffers) {
    await Offer.updateOne(
      { _id: o.offerId },
      { $inc: { usageCount: 1, totalDiscount: o.discountAmount } },
      { session: session ?? undefined }
    );
  }
  for (const c of input.appliedCombos) {
    const res = await Combo.updateOne(
      {
        _id: c.comboId,
        $or: [{ stock: null }, { $expr: { $lte: [{ $add: ['$sold', c.quantity] }, '$stock'] } }],
      },
      { $inc: { sold: c.quantity } },
      { session: session ?? undefined }
    );
    if (res.matchedCount === 0) {
      throw new AppError(`The "${c.name}" combo just sold out. Please review your cart.`, 409);
    }
  }
  const bySale = new Map<string, { qty: number; revenue: number }>();
  for (const l of input.flashLines) {
    const prev = bySale.get(l.flashSaleId) ?? { qty: 0, revenue: 0 };
    bySale.set(l.flashSaleId, { qty: prev.qty + l.quantity, revenue: prev.revenue + l.lineTotal });
  }
  for (const [id, v] of bySale) {
    const res = await FlashSale.updateOne(
      {
        _id: id,
        $or: [{ stockCap: 0 }, { $expr: { $lte: [{ $add: ['$sold', v.qty] }, '$stockCap'] } }],
      },
      { $inc: { sold: v.qty, revenue: roundMoney(v.revenue), orderCount: 1 } },
      { session: session ?? undefined }
    );
    if (res.matchedCount === 0) {
      throw new AppError('Flash sale stock just ran out. Please review your cart.', 409);
    }
  }
};
