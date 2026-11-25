import { Schema, model, Document, Types } from 'mongoose';

export const REVIEW_STATUSES = ['pending', 'approved', 'rejected'] as const;
export type ReviewStatus = (typeof REVIEW_STATUSES)[number];

export interface IReview extends Document {
  _id: Types.ObjectId;
  product: Types.ObjectId;
  user: Types.ObjectId;
  /** Snapshot so the review still shows a name if the account changes. */
  userName: string;
  rating: number;
  title?: string;
  comment: string;
  images: string[];
  /** The reviewer received this product in a delivered order. */
  isVerifiedPurchase: boolean;
  status: ReviewStatus;
  /** Shown in the home page reviews panel. */
  isFeatured: boolean;
  adminReply?: string;
  adminRepliedAt?: Date | null;
  moderatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const reviewSchema = new Schema<IReview>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true, trim: true, maxlength: 120 },
    rating: { type: Number, required: true, min: 1, max: 5 },
    title: { type: String, trim: true, maxlength: 150 },
    comment: { type: String, required: true, trim: true, maxlength: 3000 },
    images: { type: [String], default: [] },
    isVerifiedPurchase: { type: Boolean, default: false },
    status: { type: String, enum: REVIEW_STATUSES, default: 'pending' },
    isFeatured: { type: Boolean, default: false },
    adminReply: { type: String, trim: true, maxlength: 2000 },
    adminRepliedAt: { type: Date, default: null },
    moderatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

// One review per customer per product.
reviewSchema.index({ product: 1, user: 1 }, { unique: true });
reviewSchema.index({ product: 1, status: 1, createdAt: -1 });
reviewSchema.index({ status: 1, isFeatured: 1, createdAt: -1 });

export const Review = model<IReview>('Review', reviewSchema);
