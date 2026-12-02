/**
 * Automatic promotions applied at checkout (no code needed):
 *  - Offer: cart-level discount / free shipping / free gift
 *  - Combo: a set of products sold together for a bundle price
 *  - FlashSale: time-boxed % off selected products, optionally capped in units
 */
import { Schema, model, Document, Types } from 'mongoose';

const toJSON = {
  virtuals: true,
  transform(_doc: unknown, ret: Record<string, unknown>) {
    delete ret.__v;
    delete ret.id;
    return ret;
  },
};

const audit = {
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
};

/** "running" etc. — derived, never stored. */
export type ScheduleState = 'draft' | 'scheduled' | 'running' | 'expired';

export const scheduleState = (
  p: { isActive: boolean; startsAt?: Date | null; endsAt?: Date | null },
  now = new Date()
): ScheduleState => {
  if (!p.isActive) return 'draft';
  if (p.startsAt && p.startsAt > now) return 'scheduled';
  if (p.endsAt && p.endsAt <= now) return 'expired';
  return 'running';
};

/** Mongo filter for promotions that are on right now. */
export const liveFilter = (now = new Date()) => ({
  isActive: true,
  $and: [
    { $or: [{ startsAt: null }, { startsAt: { $exists: false } }, { startsAt: { $lte: now } }] },
    { $or: [{ endsAt: null }, { endsAt: { $exists: false } }, { endsAt: { $gt: now } }] },
  ],
});

// ---------------------------------------------------------------------------
// Offers
// ---------------------------------------------------------------------------

export const OFFER_TYPES = ['percent', 'flat', 'bogo', 'free_gift', 'free_shipping'] as const;
export type OfferType = (typeof OFFER_TYPES)[number];
export const OFFER_SCOPES = ['all', 'products', 'categories', 'brands'] as const;
export type OfferScope = (typeof OFFER_SCOPES)[number];

export interface IOffer extends Document {
  _id: Types.ObjectId;
  title: string;
  description?: string;
  type: OfferType;
  /** percent: 1-100; flat: amount; unused for the other types. */
  value: number;
  maxDiscountAmount?: number | null;
  appliesTo: OfferScope;
  products: Types.ObjectId[];
  categories: Types.ObjectId[];
  brands: Types.ObjectId[];
  /** Cart subtotal needed before the offer applies. */
  minOrderAmount: number;
  /** bogo: buy `buyQuantity`, get `getQuantity` of the same item free. */
  buyQuantity: number;
  getQuantity: number;
  /** free_gift */
  giftProduct?: Types.ObjectId | null;
  giftQuantity: number;
  startsAt?: Date | null;
  endsAt?: Date | null;
  isActive: boolean;
  showBadge: boolean;
  badgeText?: string;
  /** Orders that used it. */
  usageCount: number;
  totalDiscount: number;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const offerSchema = new Schema<IOffer>(
  {
    title: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 1000 },
    type: { type: String, enum: OFFER_TYPES, required: true },
    value: { type: Number, default: 0, min: 0 },
    maxDiscountAmount: { type: Number, min: 0, default: null },
    appliesTo: { type: String, enum: OFFER_SCOPES, default: 'all' },
    products: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    categories: [{ type: Schema.Types.ObjectId, ref: 'Category' }],
    brands: [{ type: Schema.Types.ObjectId, ref: 'Brand' }],
    minOrderAmount: { type: Number, default: 0, min: 0 },
    buyQuantity: { type: Number, default: 1, min: 1 },
    getQuantity: { type: Number, default: 1, min: 1 },
    giftProduct: { type: Schema.Types.ObjectId, ref: 'Product', default: null },
    giftQuantity: { type: Number, default: 1, min: 1 },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    isActive: { type: Boolean, default: true },
    showBadge: { type: Boolean, default: true },
    badgeText: { type: String, trim: true, maxlength: 60 },
    usageCount: { type: Number, default: 0, min: 0 },
    totalDiscount: { type: Number, default: 0, min: 0 },
    ...audit,
  },
  { timestamps: true, toJSON }
);
offerSchema.index({ isActive: 1, startsAt: 1, endsAt: 1 });
offerSchema.virtual('state').get(function (this: IOffer) {
  return scheduleState(this);
});

export const Offer = model<IOffer>('Offer', offerSchema);

// ---------------------------------------------------------------------------
// Combos
// ---------------------------------------------------------------------------

export interface IComboItem {
  product: Types.ObjectId;
  variationId?: Types.ObjectId | null;
  quantity: number;
}

export interface ICombo extends Document {
  _id: Types.ObjectId;
  name: string;
  slug: string;
  description?: string;
  image?: string;
  items: IComboItem[];
  /** Price for the whole bundle. */
  price: number;
  /** Bundles that may be sold; null = unlimited. */
  stock: number | null;
  sold: number;
  startsAt?: Date | null;
  endsAt?: Date | null;
  isActive: boolean;
  displayOrder: number;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const comboItemSchema = new Schema<IComboItem>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    variationId: { type: Schema.Types.ObjectId, default: null },
    quantity: { type: Number, required: true, min: 1, max: 100 },
  },
  { _id: false }
);

const comboSchema = new Schema<ICombo>(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    description: { type: String, trim: true, maxlength: 2000 },
    image: { type: String, trim: true, maxlength: 2048 },
    items: {
      type: [comboItemSchema],
      validate: { validator: (v: unknown[]) => v.length >= 2, message: 'A combo needs at least 2 items' },
    },
    price: { type: Number, required: true, min: 0 },
    stock: { type: Number, min: 0, default: null },
    sold: { type: Number, default: 0, min: 0 },
    startsAt: { type: Date, default: null },
    endsAt: { type: Date, default: null },
    isActive: { type: Boolean, default: true },
    displayOrder: { type: Number, default: 0 },
    ...audit,
  },
  { timestamps: true, toJSON }
);
comboSchema.index({ isActive: 1, displayOrder: 1 });
comboSchema.virtual('state').get(function (this: ICombo) {
  return scheduleState(this);
});

export const Combo = model<ICombo>('Combo', comboSchema);

// ---------------------------------------------------------------------------
// Flash sales
// ---------------------------------------------------------------------------

export interface IFlashSale extends Document {
  _id: Types.ObjectId;
  name: string;
  description?: string;
  banner?: string;
  /** % off the regular price. */
  discountPercent: number;
  products: Types.ObjectId[];
  startsAt: Date;
  endsAt: Date;
  /** Max units sold at the sale price across all products; 0 = no cap. */
  stockCap: number;
  sold: number;
  revenue: number;
  orderCount: number;
  /** false = draft. */
  isActive: boolean;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const flashSaleSchema = new Schema<IFlashSale>(
  {
    name: { type: String, required: true, trim: true, maxlength: 160 },
    description: { type: String, trim: true, maxlength: 1000 },
    banner: { type: String, trim: true, maxlength: 2048 },
    discountPercent: { type: Number, required: true, min: 1, max: 95 },
    products: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    startsAt: { type: Date, required: true },
    endsAt: { type: Date, required: true },
    stockCap: { type: Number, default: 0, min: 0 },
    sold: { type: Number, default: 0, min: 0 },
    revenue: { type: Number, default: 0, min: 0 },
    orderCount: { type: Number, default: 0, min: 0 },
    isActive: { type: Boolean, default: true },
    ...audit,
  },
  { timestamps: true, toJSON }
);
flashSaleSchema.index({ isActive: 1, startsAt: 1, endsAt: 1 });
flashSaleSchema.index({ products: 1 });
flashSaleSchema.virtual('state').get(function (this: IFlashSale) {
  const s = scheduleState(this);
  // The dashboard calls a running sale "live" and a stopped one "ended".
  return s === 'running' ? 'live' : s === 'expired' ? 'ended' : s;
});

export const FlashSale = model<IFlashSale>('FlashSale', flashSaleSchema);
