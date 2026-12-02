import { Schema, model, Document, Types } from 'mongoose';

const toJSON = {
  transform(_doc: unknown, ret: Record<string, unknown>) {
    delete ret.__v;
    return ret;
  },
};

/** Storefront information pages (About, Privacy Policy, ...). */
export interface IPage extends Document {
  _id: Types.ObjectId;
  slug: string;
  title: string;
  /** HTML or Markdown, as written in the dashboard editor. */
  body: string;
  metaTitle?: string;
  metaDescription?: string;
  isPublished: boolean;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const pageSchema = new Schema<IPage>(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true, maxlength: 80 },
    title: { type: String, required: true, trim: true, maxlength: 160 },
    body: { type: String, default: '', maxlength: 90_000 },
    metaTitle: { type: String, trim: true, maxlength: 160 },
    metaDescription: { type: String, trim: true, maxlength: 320 },
    isPublished: { type: Boolean, default: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, toJSON }
);

export const Page = model<IPage>('Page', pageSchema);

export interface IFaq extends Document {
  _id: Types.ObjectId;
  question: string;
  answer: string;
  category?: string;
  displayOrder: number;
  isActive: boolean;
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const faqSchema = new Schema<IFaq>(
  {
    question: { type: String, required: true, trim: true, maxlength: 300 },
    answer: { type: String, required: true, trim: true, maxlength: 5000 },
    category: { type: String, trim: true, maxlength: 80 },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true, toJSON }
);
faqSchema.index({ isActive: 1, displayOrder: 1 });

export const Faq = model<IFaq>('Faq', faqSchema);
