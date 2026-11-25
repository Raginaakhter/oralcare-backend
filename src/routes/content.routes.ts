import { Router, RequestHandler } from 'express';
import { ZodType } from 'zod';
import { requireAuth } from '../middlewares/auth';
import { requirePermission } from '../middlewares/permissions';
import { validateBody } from '../middlewares/validate';
import { newsletterLimiter, reviewLimiter } from '../middlewares/rateLimit';
import { reorderSchema } from '../schemas/cms.schemas';
import * as s from '../schemas/content.schemas';
import * as c from '../controllers/content.controller';

type CrudHandlers = Record<'list' | 'get' | 'create' | 'update' | 'remove' | 'reorder', RequestHandler>;

/** GET / · POST / · PATCH /reorder · GET /:id · PATCH /:id · DELETE /:id */
const adminCrudRouter = (
  h: CrudHandlers,
  createSchema: ZodType,
  updateSchema: ZodType,
  opts: { reorder?: boolean } = {}
): Router => {
  const r = Router();
  r.use(requireAuth, requirePermission('content:manage'));
  r.get('/', h.list);
  r.post('/', validateBody(createSchema), h.create);
  if (opts.reorder) r.patch('/reorder', validateBody(reorderSchema), h.reorder);
  r.get('/:id', h.get);
  r.patch('/:id', validateBody(updateSchema), h.update);
  r.delete('/:id', h.remove);
  return r;
};

// ---------------------------------------------------------------- Admin
export const adminDealRouter = adminCrudRouter(c.dealAdmin, s.createDealSchema, s.updateDealSchema, { reorder: true });
export const adminLookRouter = adminCrudRouter(c.lookAdmin, s.createLookSchema, s.updateLookSchema, { reorder: true });
export const adminBlogRouter = adminCrudRouter(c.blogAdmin, s.createBlogPostSchema, s.updateBlogPostSchema);
export const adminTestimonialRouter = adminCrudRouter(
  c.testimonialAdmin,
  s.createTestimonialSchema,
  s.updateTestimonialSchema,
  { reorder: true }
);
export const adminInstagramRouter = adminCrudRouter(
  c.instagramAdmin,
  s.createInstagramPostSchema,
  s.updateInstagramPostSchema,
  { reorder: true }
);

export const adminReviewRouter = Router();
adminReviewRouter.use(requireAuth, requirePermission('reviews:manage'));
adminReviewRouter.get('/', c.reviewAdmin.list);
adminReviewRouter.get('/:id', c.reviewAdmin.get);
adminReviewRouter.patch('/:id', validateBody(s.moderateReviewSchema), c.reviewAdmin.update);
adminReviewRouter.delete('/:id', c.reviewAdmin.remove);

export const adminNewsletterRouter = Router();
adminNewsletterRouter.use(requireAuth, requirePermission('content:manage'));
adminNewsletterRouter.get('/', c.newsletterAdmin.list);
adminNewsletterRouter.get('/export', c.newsletterAdmin.exportCsv);
adminNewsletterRouter.post('/', validateBody(s.adminSubscriberSchema), c.newsletterAdmin.create);
adminNewsletterRouter.get('/:id', c.newsletterAdmin.get);
adminNewsletterRouter.patch('/:id', validateBody(s.updateSubscriberSchema), c.newsletterAdmin.update);
adminNewsletterRouter.delete('/:id', c.newsletterAdmin.remove);

// ---------------------------------------------------------------- Storefront
export const dealRouter = Router();
dealRouter.get('/active', c.activeDeals);

export const lookRouter = Router();
lookRouter.get('/', c.publicLooks);

export const blogRouter = Router();
blogRouter.get('/', c.publicBlogList);
blogRouter.get('/:slug', c.publicBlogPost);

export const testimonialRouter = Router();
testimonialRouter.get('/', c.publicTestimonials);

export const instagramRouter = Router();
instagramRouter.get('/', c.publicInstagram);

/** Mounted at /products/:idOrSlug/reviews */
export const productReviewRouter = Router({ mergeParams: true });
productReviewRouter.get('/', c.productReviews);
productReviewRouter.post('/', requireAuth, reviewLimiter, validateBody(s.createReviewSchema), c.createReview);

export const reviewRouter = Router();
reviewRouter.get('/featured', c.featuredReviews);
reviewRouter.get('/summary', c.reviewSummary);
reviewRouter.get('/my-reviews', requireAuth, c.myReviews);
reviewRouter.patch('/:id', requireAuth, reviewLimiter, validateBody(s.updateReviewSchema), c.updateMyReview);
reviewRouter.delete('/:id', requireAuth, c.deleteMyReview);

export const newsletterRouter = Router();
newsletterRouter.post('/subscribe', newsletterLimiter, validateBody(s.subscribeSchema), c.subscribe);
newsletterRouter.post('/unsubscribe', newsletterLimiter, validateBody(s.unsubscribeSchema), c.unsubscribe);
newsletterRouter.get('/unsubscribe', newsletterLimiter, c.unsubscribeLink);
