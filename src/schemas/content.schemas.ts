import { z } from 'zod';
import { objectId } from './order.schemas';
import { imageRef } from './shared.schemas';
/** Link target: absolute URL or an in-site path. */
const linkRef = imageRef;
const displayOrder = z.number().int().min(0);
const accent = z.string().trim().max(40);

/** Makes every field optional and requires at least one. */
const partialUpdate = <T extends z.ZodRawShape>(shape: T) =>
  z
    .object(shape)
    .partial()
    .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

// ---- Deal of the Day ----
const dealShape = {
  product: objectId,
  title: z.string().trim().min(2).max(200),
  description: z.string().trim().max(1000).optional(),
  badgeText: z.string().trim().max(80).optional(),
  image: imageRef.optional(),
  startsAt: z.coerce.date().optional(),
  endsAt: z.coerce.date(),
  displayOrder: displayOrder.default(0),
  isActive: z.boolean().default(true),
};
export const createDealSchema = z
  .object(dealShape)
  .refine((v) => !v.startsAt || v.startsAt < v.endsAt, {
    message: 'endsAt must be after startsAt',
    path: ['endsAt'],
  });
export const updateDealSchema = partialUpdate({
  ...dealShape,
  displayOrder,
  isActive: z.boolean(),
});

// ---- Shop the Look ----
const lookShape = {
  title: z.string().trim().min(2).max(200),
  tag: z.string().trim().max(60).optional(),
  description: z.string().trim().max(500).optional(),
  image: imageRef.optional(),
  products: z.array(objectId).max(12).default([]),
  link: linkRef.optional(),
  accent: accent.optional(),
  layout: z.enum(['feature', 'tile']).default('tile'),
  displayOrder: displayOrder.default(0),
  isActive: z.boolean().default(true),
};
export const createLookSchema = z.object(lookShape);
export const updateLookSchema = partialUpdate({
  ...lookShape,
  products: z.array(objectId).max(12),
  layout: z.enum(['feature', 'tile']),
  displayOrder,
  isActive: z.boolean(),
});

// ---- Blog ----
const blogSection = z.object({
  heading: z.string().trim().min(1).max(250),
  content: z.string().min(1).max(20000),
  tip: z.string().trim().max(1000).optional(),
});
const blogShape = {
  title: z.string().trim().min(3).max(250),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9-]+$/i, 'Slug may contain letters, digits and dashes only')
    .max(120)
    .optional(),
  tag: z.string().trim().max(60).optional(),
  excerpt: z.string().trim().min(10).max(500),
  author: z.string().trim().min(2).max(120),
  authorRole: z.string().trim().max(120).optional(),
  coverImage: imageRef.optional(),
  accent: accent.optional(),
  isFeatured: z.boolean().default(false),
  sections: z.array(blogSection).max(50).default([]),
  recommendedProducts: z.array(objectId).max(12).default([]),
  isPublished: z.boolean().default(false),
  publishedAt: z.coerce.date().nullable().optional(),
  metaTitle: z.string().trim().max(160).optional(),
  metaDescription: z.string().trim().max(320).optional(),
};
export const createBlogPostSchema = z.object(blogShape);
export const updateBlogPostSchema = partialUpdate({
  ...blogShape,
  isFeatured: z.boolean(),
  sections: z.array(blogSection).max(50),
  recommendedProducts: z.array(objectId).max(12),
  isPublished: z.boolean(),
});

// ---- Testimonials ----
const testimonialShape = {
  type: z.enum(['expert', 'customer']).default('customer'),
  name: z.string().trim().min(2).max(120),
  role: z.string().trim().max(160).optional(),
  quote: z.string().trim().min(5).max(1000),
  image: imageRef.optional(),
  rating: z.number().int().min(1).max(5).default(5),
  isVerified: z.boolean().default(false),
  displayOrder: displayOrder.default(0),
  isActive: z.boolean().default(true),
};
export const createTestimonialSchema = z.object(testimonialShape);
export const updateTestimonialSchema = partialUpdate({
  ...testimonialShape,
  type: z.enum(['expert', 'customer']),
  rating: z.number().int().min(1).max(5),
  isVerified: z.boolean(),
  displayOrder,
  isActive: z.boolean(),
});

// ---- Instagram ----
const instagramShape = {
  image: imageRef,
  link: z.string().trim().url().max(2048).optional(),
  caption: z.string().trim().max(500).optional(),
  displayOrder: displayOrder.default(0),
  isActive: z.boolean().default(true),
};
export const createInstagramPostSchema = z.object(instagramShape);
export const updateInstagramPostSchema = partialUpdate({
  ...instagramShape,
  displayOrder,
  isActive: z.boolean(),
});

// ---- Reviews ----
export const createReviewSchema = z.object({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(150).optional(),
  comment: z.string().trim().min(5).max(3000),
  images: z.array(imageRef).max(5).default([]),
});
export const updateReviewSchema = partialUpdate({
  rating: z.number().int().min(1).max(5),
  title: z.string().trim().max(150),
  comment: z.string().trim().min(5).max(3000),
  images: z.array(imageRef).max(5),
});
export const moderateReviewSchema = partialUpdate({
  status: z.enum(['pending', 'approved', 'rejected']),
  isFeatured: z.boolean(),
  adminReply: z.string().trim().max(2000).nullable(),
});

// ---- Newsletter ----
export const subscribeSchema = z.object({
  email: z.string().trim().toLowerCase().email().max(254),
  name: z.string().trim().max(120).optional(),
  source: z.string().trim().max(40).optional(),
});
export const unsubscribeSchema = z.object({ token: z.string().trim().min(16).max(256) });
export const adminSubscriberSchema = subscribeSchema;
export const updateSubscriberSchema = partialUpdate({
  name: z.string().trim().max(120),
  status: z.enum(['subscribed', 'unsubscribed']),
});

export type CreateDealInput = z.infer<typeof createDealSchema>;
export type UpdateDealInput = z.infer<typeof updateDealSchema>;
export type CreateLookInput = z.infer<typeof createLookSchema>;
export type UpdateLookInput = z.infer<typeof updateLookSchema>;
export type CreateBlogPostInput = z.infer<typeof createBlogPostSchema>;
export type UpdateBlogPostInput = z.infer<typeof updateBlogPostSchema>;
export type CreateReviewInput = z.infer<typeof createReviewSchema>;
export type UpdateReviewInput = z.infer<typeof updateReviewSchema>;
export type ModerateReviewInput = z.infer<typeof moderateReviewSchema>;
export type SubscribeInput = z.infer<typeof subscribeSchema>;
export type UpdateSubscriberInput = z.infer<typeof updateSubscriberSchema>;
