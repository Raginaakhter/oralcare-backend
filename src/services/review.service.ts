import { QueryFilter, Types } from 'mongoose';
import { Review, IReview, ReviewStatus } from '../models/review.model';
import { Product } from '../models/product.model';
import { Order } from '../models/order.model';
import type { OrderStatus } from '../config/order.config';
import { User } from '../models/user.model';
import { AppError } from '../utils/AppError';
import { alertStaff } from './staffAlert.service';
import { escapeRegex } from '../utils/escapeRegex';
import { isObjectId, pageParams, paginated, Paginated } from '../utils/query';
import type {
  CreateReviewInput,
  UpdateReviewInput,
  ModerateReviewInput,
} from '../schemas/content.schemas';

/** Orders in these states mean the customer actually received the product. */
const RECEIVED_STATUSES: OrderStatus[] = ['delivered', 'returned', 'refunded'];

const PUBLIC_FIELDS = '-moderatedBy -user';

const findPublicProductId = async (idOrSlug: string): Promise<Types.ObjectId> => {
  const slug = idOrSlug.toLowerCase();
  const p = await Product.findOne({
    ...(isObjectId(idOrSlug) ? { _id: idOrSlug } : { slug }),
    isDeleted: false,
    isActive: true,
    isPublished: true,
  }).select('_id');
  if (!p) throw new AppError('Product not found', 404);
  return p._id;
};

/** Recalculates a product's average rating and count from its approved reviews. */
export const recomputeProductRating = async (productId: Types.ObjectId | string): Promise<void> => {
  const pid = new Types.ObjectId(String(productId));
  const [agg] = await Review.aggregate<{ avg: number; count: number }>([
    { $match: { product: pid, status: 'approved' } },
    { $group: { _id: null, avg: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]);
  await Product.updateOne(
    { _id: pid },
    {
      $set: {
        averageRating: agg ? Math.round(agg.avg * 10) / 10 : 0,
        reviewCount: agg?.count ?? 0,
      },
    }
  );
};

const ratingSummary = async (match: QueryFilter<IReview>) => {
  const rows = await Review.aggregate<{ _id: number; count: number }>([
    { $match: match },
    { $group: { _id: '$rating', count: { $sum: 1 } } },
  ]);
  const distribution: Record<string, number> = { 1: 0, 2: 0, 3: 0, 4: 0, 5: 0 };
  let total = 0;
  let sum = 0;
  for (const r of rows) {
    distribution[r._id] = r.count;
    total += r.count;
    sum += r._id * r.count;
  }
  return {
    averageRating: total ? Math.round((sum / total) * 10) / 10 : 0,
    totalReviews: total,
    distribution,
  };
};

// ---- Customer ----

export const createReview = async (
  userId: string,
  productIdOrSlug: string,
  input: CreateReviewInput
): Promise<IReview> => {
  const productId = await findPublicProductId(productIdOrSlug);
  const user = await User.findById(userId).select('fullName');
  if (!user) throw new AppError('User not found', 401);

  const isVerifiedPurchase =
    (await Order.exists({
      customer: userId,
      'items.product': productId,
      status: { $in: RECEIVED_STATUSES },
    })) !== null;

  let review: IReview;
  try {
    review = await Review.create({
      ...input,
      product: productId,
      user: userId,
      userName: user.fullName,
      isVerifiedPurchase,
      // Buyers are published straight away; other reviews wait for moderation.
      status: isVerifiedPurchase ? 'approved' : 'pending',
    });
  } catch (err) {
    if ((err as { code?: number }).code === 11000) {
      throw new AppError('You have already reviewed this product. Edit your existing review instead.', 409);
    }
    throw err;
  }
  if (review.status === 'approved') await recomputeProductRating(productId);
  await alertStaff('new_review', {
    kind: 'review',
    title: review.status === 'pending' ? 'Review waiting for approval' : 'New product review',
    body: `${user.fullName} rated a product ${review.rating}/5${review.status === 'pending' ? ' — needs moderation' : ''}.`,
    href: `/admin-dashboard/reviews?id=${review._id}`,
    data: { reviewId: review._id.toString(), productId: productId.toString(), status: review.status },
  });
  return review;
};

export const listProductReviews = async (
  productIdOrSlug: string,
  q: { rating?: number; sort?: string; page?: number; limit?: number }
) => {
  const productId = await findPublicProductId(productIdOrSlug);
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 50);
  const base: QueryFilter<IReview> = { product: productId, status: 'approved' };
  const filter: QueryFilter<IReview> = { ...base };
  if (q.rating) filter.rating = q.rating;
  const sorts: Record<string, Record<string, 1 | -1>> = {
    newest: { createdAt: -1 },
    highest: { rating: -1, createdAt: -1 },
    lowest: { rating: 1, createdAt: -1 },
  };
  const [items, total, summary] = await Promise.all([
    Review.find(filter)
      .sort(sorts[q.sort ?? 'newest'] ?? sorts.newest)
      .skip(skip)
      .limit(pageSize)
      .select(PUBLIC_FIELDS),
    Review.countDocuments(filter),
    ratingSummary(base),
  ]);
  return { ...paginated(items, total, page, pageSize), summary };
};

export const listMyReviews = async (userId: string, q: { page?: number; limit?: number }) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 50);
  const filter = { user: userId };
  const [items, total] = await Promise.all([
    Review.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('product', 'productName slug thumbnail'),
    Review.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

const findOwnReview = async (userId: string, id: string) => {
  const review = await Review.findOne({ _id: id, user: userId });
  if (!review) throw new AppError('Review not found', 404);
  return review;
};

export const updateMyReview = async (
  userId: string,
  id: string,
  input: UpdateReviewInput
): Promise<IReview> => {
  const review = await findOwnReview(userId, id);
  review.set(input);
  // Edited reviews from non-buyers go back into the moderation queue.
  if (!review.isVerifiedPurchase) {
    review.status = 'pending';
    review.isFeatured = false;
  }
  await review.save();
  await recomputeProductRating(review.product);
  return review;
};

export const deleteMyReview = async (userId: string, id: string): Promise<void> => {
  const review = await findOwnReview(userId, id);
  await review.deleteOne();
  await recomputeProductRating(review.product);
};

// ---- Storefront ----

/** Reviews for the home page panel: featured first, topped up with recent 4-5 star reviews. */
export const listFeaturedReviews = async (limit = 6) => {
  const n = Math.min(20, Math.max(1, limit));
  const featured = await Review.find({ status: 'approved', isFeatured: true })
    .sort({ createdAt: -1 })
    .limit(n)
    .select(PUBLIC_FIELDS)
    .populate('product', 'productName slug thumbnail');
  if (featured.length >= n) return featured;
  const more = await Review.find({
    status: 'approved',
    isFeatured: false,
    rating: { $gte: 4 },
  })
    .sort({ createdAt: -1 })
    .limit(n - featured.length)
    .select(PUBLIC_FIELDS)
    .populate('product', 'productName slug thumbnail');
  return [...featured, ...more];
};

/** Store-wide rating, e.g. "4.8 from 542 reviews". */
export const getStoreReviewSummary = () => ratingSummary({ status: 'approved' });

// ---- Admin ----

export const listReviewsAdmin = async (q: {
  status?: ReviewStatus[];
  product?: string;
  rating?: number;
  isFeatured?: boolean;
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<IReview>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: QueryFilter<IReview> = {};
  if (q.status?.length) filter.status = { $in: q.status };
  if (q.product) filter.product = new Types.ObjectId(q.product);
  if (q.rating) filter.rating = q.rating;
  if (typeof q.isFeatured === 'boolean') filter.isFeatured = q.isFeatured;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ comment: re }, { title: re }, { userName: re }];
  }
  const [items, total] = await Promise.all([
    Review.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .populate('product', 'productName slug')
      .populate('user', 'fullName email'),
    Review.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getReviewAdmin = async (id: string): Promise<IReview> => {
  const review = await Review.findById(id)
    .populate('product', 'productName slug')
    .populate('user', 'fullName email')
    .populate('moderatedBy', 'fullName role');
  if (!review) throw new AppError('Review not found', 404);
  return review;
};

export const moderateReview = async (
  id: string,
  input: ModerateReviewInput,
  actorId: string
): Promise<IReview> => {
  const review = await Review.findById(id);
  if (!review) throw new AppError('Review not found', 404);
  const status = input.status ?? review.status;
  if (input.isFeatured && status !== 'approved') {
    throw new AppError('Only approved reviews can be featured', 400);
  }
  if (input.status) review.status = input.status;
  if (input.isFeatured !== undefined) review.isFeatured = input.isFeatured;
  if (review.status !== 'approved') review.isFeatured = false;
  if (input.adminReply !== undefined) {
    review.adminReply = input.adminReply ?? undefined;
    review.adminRepliedAt = input.adminReply ? new Date() : null;
  }
  review.moderatedBy = new Types.ObjectId(actorId);
  await review.save();
  await recomputeProductRating(review.product);
  return review;
};

export const deleteReviewAdmin = async (id: string): Promise<void> => {
  const review = await Review.findByIdAndDelete(id);
  if (!review) throw new AppError('Review not found', 404);
  await recomputeProductRating(review.product);
};
