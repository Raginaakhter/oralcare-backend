import { QueryFilter, Types } from 'mongoose';
import {
  Offer,
  IOffer,
  Combo,
  ICombo,
  FlashSale,
  IFlashSale,
  liveFilter,
  ScheduleState,
  OfferType,
} from '../models/promotion.models';
import { Product } from '../models/product.model';
import { Category } from '../models/category.model';
import { Brand } from '../models/brand.model';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { uniqueSlug } from '../utils/slug';
import { roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';

type Body = Record<string, unknown>;

const oid = (id: string) => new Types.ObjectId(id);

/** Mongo filter for a derived schedule state. */
const stateFilter = (state: ScheduleState | 'live' | 'ended', now = new Date()): QueryFilter<Body> => {
  switch (state) {
    case 'draft':
      return { isActive: false };
    case 'scheduled':
      return { isActive: true, startsAt: { $gt: now } };
    case 'expired':
    case 'ended':
      return { isActive: true, endsAt: { $ne: null, $lte: now } };
    default:
      return liveFilter(now);
  }
};

const assertProductsExist = async (productIds: string[], label = 'product'): Promise<void> => {
  const unique = [...new Set(productIds)];
  if (!unique.length) return;
  const found = await Product.countDocuments({ _id: { $in: unique.map(oid) }, isDeleted: false });
  if (found !== unique.length) throw new AppError(`One or more ${label}s were not found`, 400);
};

const assertRefsExist = async (input: Body): Promise<void> => {
  if (Array.isArray(input.products)) await assertProductsExist(input.products as string[]);
  if (Array.isArray(input.categories) && input.categories.length) {
    const n = await Category.countDocuments({ _id: { $in: (input.categories as string[]).map(oid) } });
    if (n !== new Set(input.categories as string[]).size) throw new AppError('One or more categories were not found', 400);
  }
  if (Array.isArray(input.brands) && input.brands.length) {
    const n = await Brand.countDocuments({ _id: { $in: (input.brands as string[]).map(oid) } });
    if (n !== new Set(input.brands as string[]).size) throw new AppError('One or more brands were not found', 400);
  }
  if (typeof input.giftProduct === 'string') await assertProductsExist([input.giftProduct], 'gift product');
};

const applyNulls = (doc: Record<string, unknown>, input: Body): void => {
  for (const [k, v] of Object.entries(input)) {
    if (v === undefined) continue;
    doc[k] = v === null ? undefined : v;
  }
};

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

const checkOffer = (o: IOffer): void => {
  if (o.type === 'percent' && !(o.value > 0 && o.value <= 100)) {
    throw new AppError('A percent offer needs a value between 1 and 100', 400);
  }
  if (o.type === 'flat' && !(o.value > 0)) throw new AppError('A flat offer needs a value above 0', 400);
  if (o.type === 'free_gift' && !o.giftProduct) throw new AppError('Pick the gift product', 400);
  if (o.appliesTo !== 'all' && !(o[o.appliesTo] as Types.ObjectId[]).length) {
    throw new AppError(`Pick at least one of the ${o.appliesTo} this offer applies to`, 400);
  }
  if (o.startsAt && o.endsAt && o.startsAt >= o.endsAt) throw new AppError('endsAt must be after startsAt', 400);
};

export const listOffers = async (q: {
  state?: ScheduleState;
  type?: OfferType;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<IOffer>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IOffer> = {};
  if (q.state) Object.assign(filter, stateFilter(q.state));
  if (q.type) filter.type = q.type;
  if (q.search) filter.title = new RegExp(escapeRegex(q.search), 'i');
  const [items, total] = await Promise.all([
    Offer.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('giftProduct', 'productName slug thumbnail'),
    Offer.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getOffer = async (id: string): Promise<IOffer> => {
  const o = await Offer.findById(id)
    .populate('giftProduct', 'productName slug thumbnail')
    .populate('products', 'productName slug thumbnail')
    .populate('categories', 'name slug')
    .populate('brands', 'name slug');
  if (!o) throw new AppError('Offer not found', 404);
  return o;
};

export const createOffer = async (input: Body, actorId: string): Promise<IOffer> => {
  await assertRefsExist(input);
  const offer = new Offer({ ...input, createdBy: actorId, updatedBy: actorId });
  checkOffer(offer);
  await offer.save();
  return offer;
};

export const updateOffer = async (id: string, input: Body, actorId: string): Promise<IOffer> => {
  const offer = await Offer.findById(id);
  if (!offer) throw new AppError('Offer not found', 404);
  await assertRefsExist(input);
  applyNulls(offer as unknown as Record<string, unknown>, input);
  offer.updatedBy = oid(actorId);
  checkOffer(offer);
  await offer.save();
  return offer;
};

export const deleteOffer = async (id: string): Promise<void> => {
  const res = await Offer.deleteOne({ _id: id });
  if (res.deletedCount === 0) throw new AppError('Offer not found', 404);
};

/** Storefront: offers running now (GET /offers/active). */
export const activeOffers = async () =>
  Offer.find(liveFilter())
    .sort({ createdAt: -1 })
    .select('-createdBy -updatedBy -usageCount -totalDiscount')
    .populate('giftProduct', 'productName slug thumbnail regularPrice')
    .lean({ virtuals: false });

// ---------------------------------------------------------------------------
// Combos
// ---------------------------------------------------------------------------

const COMBO_PRODUCT_FIELDS = 'productName slug thumbnail images regularPrice salePrice stockQuantity variations productType isActive isPublished isDeleted';

const assertComboItems = async (items: { product: string; variationId?: string | null }[]): Promise<void> => {
  const products = await Product.find({ _id: { $in: items.map((i) => oid(i.product)) }, isDeleted: false }).select(
    'variations productType'
  );
  const byId = new Map(products.map((p) => [p._id.toString(), p]));
  for (const i of items) {
    const p = byId.get(i.product);
    if (!p) throw new AppError('One or more combo products were not found', 400);
    if (i.variationId && !p.variations.some((v) => v._id?.toString() === i.variationId)) {
      throw new AppError('Combo item variation not found', 400);
    }
  }
};

const effective = (p: { salePrice?: number | null; regularPrice: number }) =>
  typeof p.salePrice === 'number' && p.salePrice > 0 ? p.salePrice : p.regularPrice;

/** Combo with item prices, the bundle's normal value and the saving. */
const comboView = (c: ICombo | Record<string, unknown>) => {
  const o = (typeof (c as ICombo).toJSON === 'function' ? (c as ICombo).toJSON() : c) as Record<string, unknown>;
  const items = (o.items as Array<{ product: Record<string, unknown> | null; variationId?: unknown; quantity: number }>) ?? [];
  let regularTotal = 0;
  let inStock = true;
  const viewItems = items.map((i) => {
    const p = i.product;
    if (!p || p.isDeleted || !p.isActive || !p.isPublished) {
      inStock = false;
      return { ...i, unitPrice: null };
    }
    let price = effective(p as { salePrice?: number; regularPrice: number });
    let stock = Number(p.stockQuantity ?? 0);
    if (i.variationId) {
      const v = (p.variations as Array<{ _id: unknown; price?: number; stockQuantity?: number }> | undefined)?.find(
        (x) => String(x._id) === String(i.variationId)
      );
      if (v?.price && v.price > 0) price = v.price;
      stock = v?.stockQuantity ?? 0;
    }
    if (stock < i.quantity) inStock = false;
    regularTotal += price * i.quantity;
    const { variations: _v, ...product } = p;
    return { ...i, product, unitPrice: price };
  });
  const price = Number(o.price);
  const stockLeft = o.stock === null || o.stock === undefined ? null : Math.max(0, Number(o.stock) - Number(o.sold ?? 0));
  return {
    ...o,
    items: viewItems,
    regularTotal: roundMoney(regularTotal),
    savings: roundMoney(Math.max(0, regularTotal - price)),
    stockLeft,
    available: inStock && (stockLeft === null || stockLeft > 0),
  };
};

export const listCombos = async (q: { state?: ScheduleState; search?: string; page?: number; limit?: number }) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<ICombo> = {};
  if (q.state) Object.assign(filter, stateFilter(q.state));
  if (q.search) filter.name = new RegExp(escapeRegex(q.search), 'i');
  const [items, total] = await Promise.all([
    Combo.find(filter)
      .sort({ displayOrder: 1, createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('items.product', COMBO_PRODUCT_FIELDS),
    Combo.countDocuments(filter),
  ]);
  return paginated(items.map(comboView), total, page, pageSize);
};

export const getCombo = async (id: string) => {
  const c = await Combo.findById(id).populate('items.product', COMBO_PRODUCT_FIELDS);
  if (!c) throw new AppError('Combo not found', 404);
  return comboView(c);
};

export const createCombo = async (input: Body & { items: { product: string; variationId?: string | null }[]; name: string; slug?: string }, actorId: string) => {
  await assertComboItems(input.items);
  const slug = await uniqueSlug(input.slug || input.name, async (s) => !!(await Combo.exists({ slug: s })));
  const combo = await Combo.create({ ...input, slug, createdBy: actorId, updatedBy: actorId });
  return getCombo(combo._id.toString());
};

export const updateCombo = async (id: string, input: Body, actorId: string) => {
  const combo = await Combo.findById(id);
  if (!combo) throw new AppError('Combo not found', 404);
  if (Array.isArray(input.items)) await assertComboItems(input.items as { product: string; variationId?: string | null }[]);
  if (typeof input.slug === 'string' && input.slug !== combo.slug) {
    if (await Combo.exists({ slug: input.slug, _id: { $ne: combo._id } })) throw new AppError('Slug already in use', 409);
  }
  applyNulls(combo as unknown as Record<string, unknown>, input);
  combo.updatedBy = oid(actorId);
  if (combo.stock !== null && combo.stock !== undefined && combo.stock < combo.sold) {
    throw new AppError(`Stock cannot be below the ${combo.sold} already sold`, 400);
  }
  await combo.save();
  return getCombo(id);
};

export const deleteCombo = async (id: string): Promise<void> => {
  const res = await Combo.deleteOne({ _id: id });
  if (res.deletedCount === 0) throw new AppError('Combo not found', 404);
};

/** Storefront: combos on sale now (GET /combos). */
export const publicCombos = async () => {
  const combos = await Combo.find(liveFilter())
    .sort({ displayOrder: 1, createdAt: -1 })
    .select('-createdBy -updatedBy')
    .populate('items.product', COMBO_PRODUCT_FIELDS);
  return combos.map(comboView).filter((c) => c.stockLeft === null || c.stockLeft > 0);
};

// ---------------------------------------------------------------------------
// Flash sales
// ---------------------------------------------------------------------------

export const listFlashSales = async (q: {
  state?: 'live' | 'scheduled' | 'ended' | 'draft';
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<IFlashSale>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IFlashSale> = {};
  if (q.state) Object.assign(filter, stateFilter(q.state));
  if (q.search) filter.name = new RegExp(escapeRegex(q.search), 'i');
  const [items, total] = await Promise.all([
    FlashSale.find(filter)
      .sort({ startsAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('products', 'productName slug thumbnail regularPrice salePrice stockQuantity'),
    FlashSale.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getFlashSale = async (id: string): Promise<IFlashSale> => {
  const s = await FlashSale.findById(id).populate(
    'products',
    'productName slug thumbnail regularPrice salePrice stockQuantity'
  );
  if (!s) throw new AppError('Flash sale not found', 404);
  return s;
};

export const createFlashSale = async (input: Body & { products: string[] }, actorId: string) => {
  await assertProductsExist(input.products);
  const sale = await FlashSale.create({ ...input, createdBy: actorId, updatedBy: actorId });
  return getFlashSale(sale._id.toString());
};

export const updateFlashSale = async (id: string, input: Body, actorId: string) => {
  const sale = await FlashSale.findById(id);
  if (!sale) throw new AppError('Flash sale not found', 404);
  if (Array.isArray(input.products)) await assertProductsExist(input.products as string[]);
  applyNulls(sale as unknown as Record<string, unknown>, input);
  if (sale.startsAt >= sale.endsAt) throw new AppError('endsAt must be after startsAt', 400);
  if (sale.stockCap > 0 && sale.stockCap < sale.sold) {
    throw new AppError(`Stock cap cannot be below the ${sale.sold} units already sold`, 400);
  }
  sale.updatedBy = oid(actorId);
  await sale.save();
  return getFlashSale(id);
};

export const deleteFlashSale = async (id: string): Promise<void> => {
  const res = await FlashSale.deleteOne({ _id: id });
  if (res.deletedCount === 0) throw new AppError('Flash sale not found', 404);
};

/** Storefront: running flash sales with each product's sale price (GET /flash-sales/active). */
export const activeFlashSales = async () => {
  const sales = await FlashSale.find(liveFilter())
    .sort({ endsAt: 1 })
    .select('-createdBy -updatedBy -revenue -orderCount')
    .populate({
      path: 'products',
      match: { isDeleted: false, isActive: true, isPublished: true },
      select: 'productName slug thumbnail images regularPrice salePrice stockQuantity averageRating reviewCount',
    })
    .lean();
  return sales
    .filter((s) => !s.stockCap || s.sold < s.stockCap)
    .map((s) => ({
      ...s,
      remaining: s.stockCap ? s.stockCap - s.sold : null,
      products: (s.products as unknown as Array<{ regularPrice: number; salePrice?: number }>)
        .filter(Boolean)
        .map((p) => {
          const flashPrice = roundMoney(p.regularPrice * (1 - s.discountPercent / 100));
          return { ...p, flashPrice: Math.min(flashPrice, effective(p)) };
        }),
    }));
};
