import { ClientSession, QueryFilter, Types } from 'mongoose';
import { Coupon, ICoupon } from '../models/coupon.model';
import { Order } from '../models/order.model';
import { AppError } from '../utils/AppError';
import { roundMoney } from '../utils/orderNumbers';
import { escapeRegex } from '../utils/escapeRegex';
import { pageParams, paginated, Paginated } from '../utils/query';
import { NON_REVENUE_STATUSES } from '../config/order.config';
import type { CreateCouponInput, UpdateCouponInput } from '../schemas/order.schemas';

export interface CouponLine {
  productId: string;
  categoryIds: string[];
  lineTotal: number;
}

export interface CouponEvaluation {
  coupon: ICoupon;
  discountAmount: number;
  eligibleSubtotal: number;
}

const invalid = (reason: string): AppError =>
  new AppError(`Invalid coupon: ${reason}`, 400, [{ field: 'couponCode', message: reason }]);

/** Validates a coupon against the given lines and returns the discount. Throws 400 if not usable. */
export const evaluateCoupon = async (
  code: string,
  userId: string,
  lines: CouponLine[],
  session: ClientSession | null = null
): Promise<CouponEvaluation> => {
  const coupon = await Coupon.findOne({ code: code.trim().toUpperCase() }).session(session);
  if (!coupon || !coupon.isActive) throw invalid('code not found or inactive');

  const now = new Date();
  if (coupon.startsAt && coupon.startsAt > now) throw invalid('not active yet');
  if (coupon.expiresAt && coupon.expiresAt < now) throw invalid('expired');
  if (coupon.usageLimit != null && coupon.usedCount >= coupon.usageLimit) {
    throw invalid('usage limit reached');
  }

  if (coupon.usageLimitPerUser != null) {
    const used = await Order.countDocuments({
      customer: userId,
      'coupon.code': coupon.code,
      status: { $nin: NON_REVENUE_STATUSES },
    }).session(session);
    if (used >= coupon.usageLimitPerUser) throw invalid('you have already used this coupon');
  }

  const productSet = new Set(coupon.applicableProducts.map(String));
  const categorySet = new Set(coupon.applicableCategories.map(String));
  const restricted = productSet.size > 0 || categorySet.size > 0;
  const eligibleSubtotal = roundMoney(
    lines
      .filter(
        (l) =>
          !restricted ||
          productSet.has(l.productId) ||
          l.categoryIds.some((c) => categorySet.has(c))
      )
      .reduce((s, l) => s + l.lineTotal, 0)
  );
  if (eligibleSubtotal <= 0) throw invalid('not applicable to the items in your order');

  const orderSubtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
  if (orderSubtotal < coupon.minOrderAmount) {
    throw invalid(`minimum order amount is ${coupon.minOrderAmount}`);
  }

  let discount =
    coupon.discountType === 'percentage'
      ? (eligibleSubtotal * coupon.discountValue) / 100
      : coupon.discountValue;
  if (coupon.maxDiscountAmount != null) discount = Math.min(discount, coupon.maxDiscountAmount);
  discount = roundMoney(Math.min(discount, eligibleSubtotal));

  return { coupon, discountAmount: discount, eligibleSubtotal };
};

/** Atomically consumes one use; fails if the global limit was reached concurrently. */
export const reserveCouponUsage = async (
  couponId: Types.ObjectId,
  session: ClientSession | null
): Promise<void> => {
  const res = await Coupon.updateOne(
    {
      _id: couponId,
      isActive: true,
      $or: [
        { usageLimit: null },
        { $expr: { $lt: ['$usedCount', '$usageLimit'] } },
      ],
    },
    { $inc: { usedCount: 1 } },
    { session: session ?? undefined }
  );
  if (res.modifiedCount === 0) throw invalid('usage limit reached');
};

export const releaseCouponUsage = async (
  couponId: Types.ObjectId,
  session: ClientSession | null
): Promise<void> => {
  await Coupon.updateOne(
    { _id: couponId, usedCount: { $gt: 0 } },
    { $inc: { usedCount: -1 } },
    { session: session ?? undefined }
  );
};

// ---- Admin CRUD ----

export const createCoupon = async (input: CreateCouponInput, actorId: string): Promise<ICoupon> => {
  const code = input.code.toUpperCase();
  if (await Coupon.exists({ code })) throw new AppError('Coupon code already exists', 409);
  return Coupon.create({ ...input, code, createdBy: actorId });
};

export const listCoupons = async (q: {
  search?: string;
  isActive?: boolean;
  page?: number;
  limit?: number;
}): Promise<Paginated<ICoupon>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<ICoupon> = {};
  if (typeof q.isActive === 'boolean') filter.isActive = q.isActive;
  if (q.search) filter.code = new RegExp(escapeRegex(q.search), 'i');
  const [items, total] = await Promise.all([
    Coupon.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    Coupon.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getCoupon = async (id: string): Promise<ICoupon> => {
  const c = await Coupon.findById(id);
  if (!c) throw new AppError('Coupon not found', 404);
  return c;
};

export const updateCoupon = async (id: string, input: UpdateCouponInput): Promise<ICoupon> => {
  const c = await getCoupon(id);
  Object.assign(c, input);
  if (c.discountType === 'percentage' && c.discountValue > 100) {
    throw new AppError('Percentage discount cannot exceed 100', 400);
  }
  if (c.startsAt && c.expiresAt && c.startsAt >= c.expiresAt) {
    throw new AppError('expiresAt must be after startsAt', 400);
  }
  await c.save();
  return c;
};

/** Coupons referenced by orders are deactivated, not deleted, to keep history intact. */
export const deleteCoupon = async (id: string): Promise<'deleted' | 'deactivated'> => {
  const c = await getCoupon(id);
  if (await Order.exists({ 'coupon.couponId': c._id })) {
    c.isActive = false;
    await c.save();
    return 'deactivated';
  }
  await c.deleteOne();
  return 'deleted';
};
