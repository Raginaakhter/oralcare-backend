import { Schema, model, Document, Types } from 'mongoose';

export const SUBSCRIBER_STATUSES = ['subscribed', 'unsubscribed'] as const;
export type SubscriberStatus = (typeof SUBSCRIBER_STATUSES)[number];

export interface INewsletterSubscriber extends Document {
  _id: Types.ObjectId;
  email: string;
  name?: string;
  status: SubscriberStatus;
  /** Where they signed up, e.g. "home", "footer", "checkout", "admin". */
  source?: string;
  /** SHA-256 of the token in the unsubscribe link. */
  unsubscribeTokenHash: string;
  subscribedAt: Date;
  unsubscribedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const newsletterSubscriberSchema = new Schema<INewsletterSubscriber>(
  {
    email: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 254 },
    name: { type: String, trim: true, maxlength: 120 },
    status: { type: String, enum: SUBSCRIBER_STATUSES, default: 'subscribed', index: true },
    source: { type: String, trim: true, maxlength: 40 },
    unsubscribeTokenHash: { type: String, required: true, index: true, select: false },
    subscribedAt: { type: Date, default: Date.now },
    unsubscribedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        const r = ret as Record<string, unknown>;
        delete r.__v;
        delete r.unsubscribeTokenHash;
        return r;
      },
    },
  }
);

export const NewsletterSubscriber = model<INewsletterSubscriber>(
  'NewsletterSubscriber',
  newsletterSubscriberSchema
);
