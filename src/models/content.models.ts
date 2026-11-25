/**
 * Storefront content managed from the admin dashboard: Deal of the Day,
 * Shop the Look, blog / health tips, testimonials and the Instagram grid.
 */
import { Schema, model, Document, Types } from 'mongoose';

const toJSON = {
  transform(_doc: unknown, ret: Record<string, unknown>) {
    delete ret.__v;
    return ret;
  },
};

const audit = {
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
  updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
};

interface Audited {
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

// ---------------------------------------------------------------------------
// Deal of the Day
// ---------------------------------------------------------------------------

export interface IDeal extends Document, Audited {
  _id: Types.ObjectId;
  product: Types.ObjectId;
  title: string;
  description?: string;
  /** e.g. "Up to 25% Off Today". */
  badgeText?: string;
  /** Overrides the product image. */
  image?: string;
  startsAt: Date;
  /** Drives the storefront countdown. */
  endsAt: Date;
  displayOrder: number;
  isActive: boolean;
}

const dealSchema = new Schema<IDeal>(
  {
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    title: { type: String, required: true, trim: true, maxlength: 200 },
    description: { type: String, trim: true, maxlength: 1000 },
    badgeText: { type: String, trim: true, maxlength: 80 },
    image: { type: String, trim: true, maxlength: 2048 },
    startsAt: { type: Date, required: true, default: Date.now },
    endsAt: { type: Date, required: true },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    ...audit,
  },
  { timestamps: true, toJSON }
);
dealSchema.index({ isActive: 1, startsAt: 1, endsAt: 1 });

export const Deal = model<IDeal>('Deal', dealSchema);

// ---------------------------------------------------------------------------
// Shop the Look (curated routines)
// ---------------------------------------------------------------------------

export type LookLayout = 'feature' | 'tile';

export interface ILook extends Document, Audited {
  _id: Types.ObjectId;
  title: string;
  /** Small label above the title, e.g. "Morning" or "Editor's Pick". */
  tag?: string;
  description?: string;
  image?: string;
  products: Types.ObjectId[];
  /** Where the card links; defaults to the shop. */
  link?: string;
  accent?: string;
  /** "feature" = the big card, "tile" = a small bento tile. */
  layout: LookLayout;
  displayOrder: number;
  isActive: boolean;
}

const lookSchema = new Schema<ILook>(
  {
    title: { type: String, required: true, trim: true, maxlength: 200 },
    tag: { type: String, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 500 },
    image: { type: String, trim: true, maxlength: 2048 },
    products: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    link: { type: String, trim: true, maxlength: 2048 },
    accent: { type: String, trim: true, maxlength: 40 },
    layout: { type: String, enum: ['feature', 'tile'], default: 'tile' },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    ...audit,
  },
  { timestamps: true, toJSON }
);
lookSchema.index({ isActive: 1, displayOrder: 1 });

export const Look = model<ILook>('Look', lookSchema);

// ---------------------------------------------------------------------------
// Blog posts (also feed the home page "Health Tips")
// ---------------------------------------------------------------------------

export interface IBlogSection {
  heading: string;
  content: string;
  tip?: string;
}

export interface IBlogPost extends Document, Audited {
  _id: Types.ObjectId;
  slug: string;
  title: string;
  tag?: string;
  excerpt: string;
  author: string;
  authorRole?: string;
  coverImage?: string;
  accent?: string;
  isFeatured: boolean;
  sections: IBlogSection[];
  recommendedProducts: Types.ObjectId[];
  readMinutes: number;
  isPublished: boolean;
  publishedAt?: Date | null;
  metaTitle?: string;
  metaDescription?: string;
}

const blogPostSchema = new Schema<IBlogPost>(
  {
    slug: { type: String, required: true, unique: true, lowercase: true, trim: true },
    title: { type: String, required: true, trim: true, maxlength: 250 },
    tag: { type: String, trim: true, maxlength: 60 },
    excerpt: { type: String, required: true, trim: true, maxlength: 500 },
    author: { type: String, required: true, trim: true, maxlength: 120 },
    authorRole: { type: String, trim: true, maxlength: 120 },
    coverImage: { type: String, trim: true, maxlength: 2048 },
    accent: { type: String, trim: true, maxlength: 40 },
    isFeatured: { type: Boolean, default: false },
    sections: {
      type: [
        new Schema<IBlogSection>(
          {
            heading: { type: String, required: true, trim: true, maxlength: 250 },
            content: { type: String, required: true, maxlength: 20000 },
            tip: { type: String, trim: true, maxlength: 1000 },
          },
          { _id: false }
        ),
      ],
      default: [],
    },
    recommendedProducts: [{ type: Schema.Types.ObjectId, ref: 'Product' }],
    readMinutes: { type: Number, default: 1, min: 1 },
    isPublished: { type: Boolean, default: false },
    publishedAt: { type: Date, default: null },
    metaTitle: { type: String, trim: true, maxlength: 160 },
    metaDescription: { type: String, trim: true, maxlength: 320 },
    ...audit,
  },
  { timestamps: true, toJSON }
);
blogPostSchema.index({ isPublished: 1, publishedAt: -1 });
blogPostSchema.index({ tag: 1 });

export const BlogPost = model<IBlogPost>('BlogPost', blogPostSchema);

// ---------------------------------------------------------------------------
// Testimonials (curated quotes, e.g. the "Expert Voice" card)
// ---------------------------------------------------------------------------

export type TestimonialType = 'expert' | 'customer';

export interface ITestimonial extends Document, Audited {
  _id: Types.ObjectId;
  type: TestimonialType;
  name: string;
  /** e.g. "BDS · Oral Health Specialist". */
  role?: string;
  quote: string;
  image?: string;
  rating: number;
  isVerified: boolean;
  displayOrder: number;
  isActive: boolean;
}

const testimonialSchema = new Schema<ITestimonial>(
  {
    type: { type: String, enum: ['expert', 'customer'], default: 'customer' },
    name: { type: String, required: true, trim: true, maxlength: 120 },
    role: { type: String, trim: true, maxlength: 160 },
    quote: { type: String, required: true, trim: true, maxlength: 1000 },
    image: { type: String, trim: true, maxlength: 2048 },
    rating: { type: Number, min: 1, max: 5, default: 5 },
    isVerified: { type: Boolean, default: false },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    ...audit,
  },
  { timestamps: true, toJSON }
);
testimonialSchema.index({ isActive: 1, type: 1, displayOrder: 1 });

export const Testimonial = model<ITestimonial>('Testimonial', testimonialSchema);

// ---------------------------------------------------------------------------
// Instagram grid
// ---------------------------------------------------------------------------

export interface IInstagramPost extends Document, Audited {
  _id: Types.ObjectId;
  image: string;
  /** Link to the post on Instagram. */
  link?: string;
  caption?: string;
  displayOrder: number;
  isActive: boolean;
}

const instagramPostSchema = new Schema<IInstagramPost>(
  {
    image: { type: String, required: true, trim: true, maxlength: 2048 },
    link: { type: String, trim: true, maxlength: 2048 },
    caption: { type: String, trim: true, maxlength: 500 },
    displayOrder: { type: Number, default: 0 },
    isActive: { type: Boolean, default: true },
    ...audit,
  },
  { timestamps: true, toJSON }
);
instagramPostSchema.index({ isActive: 1, displayOrder: 1 });

export const InstagramPost = model<IInstagramPost>('InstagramPost', instagramPostSchema);
