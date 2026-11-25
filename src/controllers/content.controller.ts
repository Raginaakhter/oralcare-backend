import { Request, Response } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import {
  asString,
  asBool,
  asPositiveInt,
  asEnumList,
  isObjectId,
  requireObjectIdParam,
} from '../utils/query';
import * as content from '../services/content.service';
import * as reviews from '../services/review.service';
import * as newsletter from '../services/newsletter.service';
import { REVIEW_STATUSES } from '../models/review.model';
import { ENV } from '../config/env';

const listQuery = (req: Request): content.AdminListQuery => ({
  search: asString(req.query.search),
  isActive: asBool(req.query.isActive),
  page: asPositiveInt(req.query.page, 1),
  limit: asPositiveInt(req.query.limit, 20),
});

const oneOf = <T extends string>(v: unknown, allowed: readonly T[], name: string): T | undefined => {
  const s = asString(v);
  if (s === undefined) return undefined;
  if (!allowed.includes(s as T)) throw new AppError(`${name} must be one of: ${allowed.join(', ')}`, 400);
  return s as T;
};

const ratingParam = (v: unknown): number | undefined => {
  const s = asString(v);
  if (s === undefined) return undefined;
  const n = Number(s);
  if (!Number.isInteger(n) || n < 1 || n > 5) throw new AppError('rating must be 1-5', 400);
  return n;
};

// ---------------------------------------------------------------------------
// Admin CRUD factory
// ---------------------------------------------------------------------------

interface CrudConfig {
  label: string;
  list: (req: Request) => Promise<unknown>;
  get: (id: string) => Promise<unknown>;
  create: (body: never, actorId: string) => Promise<unknown>;
  update: (id: string, body: never, actorId: string) => Promise<unknown>;
  remove: (id: string) => Promise<void>;
  reorder?: (items: content.ReorderItem[]) => Promise<number>;
}

const crudController = (c: CrudConfig) => {
  const id = (req: Request) => requireObjectIdParam(req.params.id, `${c.label.toLowerCase()} id`);
  return {
    list: asyncHandler(async (req, res) => {
      res.json({ success: true, data: await c.list(req) });
    }),
    get: asyncHandler(async (req, res) => {
      res.json({ success: true, data: await c.get(id(req)) });
    }),
    create: asyncHandler(async (req, res) => {
      const data = await c.create(req.body as never, req.user!.id);
      res.status(201).json({ success: true, message: `${c.label} created`, data });
    }),
    update: asyncHandler(async (req, res) => {
      const data = await c.update(id(req), req.body as never, req.user!.id);
      res.json({ success: true, message: `${c.label} updated`, data });
    }),
    remove: asyncHandler(async (req, res) => {
      await c.remove(id(req));
      res.json({ success: true, message: `${c.label} deleted` });
    }),
    reorder: asyncHandler(async (req, res) => {
      if (!c.reorder) throw new AppError('Not found', 404);
      const modifiedCount = await c.reorder(req.body.items);
      res.json({ success: true, message: `${c.label} order updated`, data: { modifiedCount } });
    }),
  };
};

export const dealAdmin = crudController({
  label: 'Deal',
  list: (req) =>
    content.listDealsAdmin({
      ...listQuery(req),
      status: oneOf(req.query.status, ['active', 'upcoming', 'expired'] as const, 'status'),
    }),
  get: content.getDealAdmin,
  create: content.createDeal,
  update: content.updateDeal,
  remove: content.deals.remove,
  reorder: content.deals.reorder,
});

export const lookAdmin = crudController({
  label: 'Look',
  list: (req) => content.looks.list(listQuery(req)),
  get: content.getLookAdmin,
  create: content.createLook,
  update: content.updateLook,
  remove: content.looks.remove,
  reorder: content.looks.reorder,
});

export const blogAdmin = crudController({
  label: 'Blog post',
  list: (req) => content.listBlogAdmin({ ...listQuery(req), isPublished: asBool(req.query.isPublished) }),
  get: content.blogPosts.get,
  create: content.createBlogPost,
  update: content.updateBlogPost,
  remove: content.blogPosts.remove,
});

export const testimonialAdmin = crudController({
  label: 'Testimonial',
  list: (req) => {
    const type = oneOf(req.query.type, ['expert', 'customer'] as const, 'type');
    return content.testimonials.list(listQuery(req), type ? { type } : {});
  },
  get: content.testimonials.get,
  create: content.testimonials.create,
  update: content.testimonials.update,
  remove: content.testimonials.remove,
  reorder: content.testimonials.reorder,
});

export const instagramAdmin = crudController({
  label: 'Instagram post',
  list: (req) => content.instagramPosts.list(listQuery(req)),
  get: content.instagramPosts.get,
  create: content.instagramPosts.create,
  update: content.instagramPosts.update,
  remove: content.instagramPosts.remove,
  reorder: content.instagramPosts.reorder,
});

// ---------------------------------------------------------------------------
// Storefront (public)
// ---------------------------------------------------------------------------

export const activeDeals = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await content.listActiveDeals(asPositiveInt(req.query.limit, 5)) });
});

export const publicLooks = asyncHandler(async (req, res) => {
  const layout = oneOf(req.query.layout, ['feature', 'tile'] as const, 'layout');
  res.json({ success: true, data: await content.listPublicLooks(layout) });
});

export const publicBlogList = asyncHandler(async (req, res) => {
  const data = await content.listPublicBlog({
    tag: asString(req.query.tag),
    featured: asBool(req.query.featured),
    search: asString(req.query.search),
    page: asPositiveInt(req.query.page, 1),
    limit: asPositiveInt(req.query.limit, 10),
  });
  res.json({ success: true, data });
});

export const publicBlogPost = asyncHandler(async (req, res) => {
  const slug = asString(req.params.slug);
  if (!slug) throw new AppError('Slug required', 400);
  res.json({ success: true, data: await content.getPublicBlogPost(slug) });
});

export const publicTestimonials = asyncHandler(async (req, res) => {
  const type = oneOf(req.query.type, ['expert', 'customer'] as const, 'type');
  res.json({ success: true, data: await content.listPublicTestimonials(type) });
});

export const publicInstagram = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await content.listPublicInstagramPosts(asPositiveInt(req.query.limit, 12)) });
});

// ---------------------------------------------------------------------------
// Reviews
// ---------------------------------------------------------------------------

const productParam = (req: Request): string => {
  const p = asString(req.params.idOrSlug);
  if (!p) throw new AppError('Product identifier required', 400);
  return p;
};

export const productReviews = asyncHandler(async (req, res) => {
  const data = await reviews.listProductReviews(productParam(req), {
    rating: ratingParam(req.query.rating),
    sort: oneOf(req.query.sort, ['newest', 'highest', 'lowest'] as const, 'sort'),
    page: asPositiveInt(req.query.page, 1),
    limit: asPositiveInt(req.query.limit, 10),
  });
  res.json({ success: true, data });
});

export const createReview = asyncHandler(async (req, res) => {
  const review = await reviews.createReview(req.user!.id, productParam(req), req.body);
  res.status(201).json({
    success: true,
    message:
      review.status === 'approved'
        ? 'Thanks! Your review is published.'
        : 'Thanks! Your review will appear after it is checked.',
    data: review,
  });
});

export const myReviews = asyncHandler(async (req, res) => {
  const data = await reviews.listMyReviews(req.user!.id, {
    page: asPositiveInt(req.query.page, 1),
    limit: asPositiveInt(req.query.limit, 10),
  });
  res.json({ success: true, data });
});

export const updateMyReview = asyncHandler(async (req, res) => {
  const review = await reviews.updateMyReview(req.user!.id, requireObjectIdParam(req.params.id, 'review id'), req.body);
  res.json({ success: true, message: 'Review updated', data: review });
});

export const deleteMyReview = asyncHandler(async (req, res) => {
  await reviews.deleteMyReview(req.user!.id, requireObjectIdParam(req.params.id, 'review id'));
  res.json({ success: true, message: 'Review deleted' });
});

export const featuredReviews = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await reviews.listFeaturedReviews(asPositiveInt(req.query.limit, 6)) });
});

export const reviewSummary = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await reviews.getStoreReviewSummary() });
});

export const reviewAdmin = {
  list: asyncHandler(async (req, res) => {
    const product = asString(req.query.product);
    if (product && !isObjectId(product)) throw new AppError('Invalid product id', 400);
    const data = await reviews.listReviewsAdmin({
      status: asEnumList(req.query.status, REVIEW_STATUSES, 'status'),
      product,
      rating: ratingParam(req.query.rating),
      isFeatured: asBool(req.query.isFeatured),
      search: asString(req.query.search),
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 20),
    });
    res.json({ success: true, data });
  }),
  get: asyncHandler(async (req, res) => {
    res.json({ success: true, data: await reviews.getReviewAdmin(requireObjectIdParam(req.params.id, 'review id')) });
  }),
  update: asyncHandler(async (req, res) => {
    const review = await reviews.moderateReview(
      requireObjectIdParam(req.params.id, 'review id'),
      req.body,
      req.user!.id
    );
    res.json({ success: true, message: 'Review updated', data: review });
  }),
  remove: asyncHandler(async (req, res) => {
    await reviews.deleteReviewAdmin(requireObjectIdParam(req.params.id, 'review id'));
    res.json({ success: true, message: 'Review deleted' });
  }),
};

// ---------------------------------------------------------------------------
// Newsletter
// ---------------------------------------------------------------------------

export const subscribe = asyncHandler(async (req, res) => {
  const r = await newsletter.subscribe(req.body);
  res.status(r.created ? 201 : 200).json({
    success: true,
    message: r.alreadySubscribed
      ? "You're already subscribed. Thank you!"
      : "You're subscribed! Check your inbox for a welcome email.",
  });
});

export const unsubscribe = asyncHandler(async (req, res) => {
  await newsletter.unsubscribeByToken(req.body.token);
  res.json({ success: true, message: 'You have been unsubscribed.' });
});

/** Target of the link in emails: unsubscribes and shows a small confirmation page. */
export const unsubscribeLink = async (req: Request, res: Response): Promise<void> => {
  const token = asString(req.query.token) ?? '';
  let ok = false;
  if (/^[a-f0-9]{48}$/.test(token)) {
    try {
      await newsletter.unsubscribeByToken(token);
      ok = true;
    } catch {
      ok = false;
    }
  }
  const title = ok ? 'You have been unsubscribed' : 'This link is invalid or has expired';
  const body = ok
    ? `You won't receive newsletter emails from ${ENV.STORE_NAME} any more.`
    : 'If you still receive emails, use the unsubscribe link in the latest one.';
  res
    .status(ok ? 200 : 404)
    .type('html')
    .send(
      `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head>` +
        `<body style="font-family:Arial,Helvetica,sans-serif;background:#f6f8f9;color:#16212a;margin:0">` +
        `<div style="max-width:460px;margin:60px auto;background:#fff;border:1px solid #dbe2e7;border-radius:16px;padding:32px;text-align:center">` +
        `<h1 style="font-size:20px">${title}</h1><p>${body}</p>` +
        `<p><a href="${ENV.CLIENT_URL}" style="color:#0e7c86">Back to ${ENV.STORE_NAME}</a></p></div></body></html>`
    );
};

const subscriberStatus = (v: unknown) =>
  oneOf(v, ['subscribed', 'unsubscribed'] as const, 'status');

export const newsletterAdmin = {
  list: asyncHandler(async (req, res) => {
    const data = await newsletter.listSubscribers({
      status: subscriberStatus(req.query.status),
      search: asString(req.query.search),
      page: asPositiveInt(req.query.page, 1),
      limit: asPositiveInt(req.query.limit, 50),
    });
    res.json({ success: true, data });
  }),
  exportCsv: asyncHandler(async (req, res) => {
    const csv = await newsletter.exportSubscribersCsv(subscriberStatus(req.query.status));
    res
      .type('text/csv')
      .attachment(`newsletter-subscribers-${new Date().toISOString().slice(0, 10)}.csv`)
      .send(csv);
  }),
  create: asyncHandler(async (req, res) => {
    const r = await newsletter.subscribe({ ...req.body, source: req.body.source ?? 'admin' }, { sendWelcome: false });
    res.status(r.created ? 201 : 200).json({
      success: true,
      message: r.alreadySubscribed ? 'Email is already subscribed' : 'Subscriber added',
      data: r.subscriber,
    });
  }),
  get: asyncHandler(async (req, res) => {
    res.json({ success: true, data: await newsletter.getSubscriber(requireObjectIdParam(req.params.id, 'subscriber id')) });
  }),
  update: asyncHandler(async (req, res) => {
    const s = await newsletter.updateSubscriber(requireObjectIdParam(req.params.id, 'subscriber id'), req.body);
    res.json({ success: true, message: 'Subscriber updated', data: s });
  }),
  remove: asyncHandler(async (req, res) => {
    await newsletter.deleteSubscriber(requireObjectIdParam(req.params.id, 'subscriber id'));
    res.json({ success: true, message: 'Subscriber deleted' });
  }),
};
