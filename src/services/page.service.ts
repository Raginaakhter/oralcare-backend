import { Types } from 'mongoose';
import { Page, IPage, Faq, IFaq } from '../models/page.models';
import { AppError } from '../utils/AppError';
import { TTLCache } from '../utils/cache';
import { escapeRegex } from '../utils/escapeRegex';
import { pageSlugRegex } from '../schemas/admin.schemas';

/** The storefront's information pages; they exist (empty) before first being saved. */
export const DEFAULT_PAGES: { slug: string; title: string }[] = [
  { slug: 'about-us', title: 'About Us' },
  { slug: 'contact-us', title: 'Contact Us' },
  { slug: 'privacy-policy', title: 'Privacy Policy' },
  { slug: 'terms', title: 'Terms & Conditions' },
  { slug: 'return-refund-policy', title: 'Return & Refund Policy' },
  { slug: 'shipping-policy', title: 'Shipping Policy' },
  { slug: 'faq', title: 'FAQ' },
];

const publicCache = new TTLCache<unknown>(60_000);

const assertSlug = (slug: string): string => {
  const s = slug.trim().toLowerCase();
  if (!pageSlugRegex.test(s) || s.length > 80) throw new AppError('Invalid page slug', 400);
  return s;
};

const view = (slug: string, doc: IPage | Record<string, unknown> | null) => {
  const def = DEFAULT_PAGES.find((p) => p.slug === slug);
  const d = (doc && typeof (doc as IPage).toJSON === 'function' ? (doc as IPage).toJSON() : doc) as Record<string, unknown> | null;
  return {
    slug,
    title: (d?.title as string) ?? def?.title ?? slug,
    path: `/${slug}`,
    body: (d?.body as string) ?? '',
    metaTitle: (d?.metaTitle as string) ?? '',
    metaDescription: (d?.metaDescription as string) ?? '',
    isPublished: (d?.isPublished as boolean) ?? true,
    isDefault: !d,
    isBuiltIn: !!def,
    updatedAt: (d?.updatedAt as Date) ?? null,
  };
};

export const listPages = async () => {
  const docs = await Page.find().sort({ slug: 1 }).lean();
  const bySlug = new Map(docs.map((d) => [d.slug, d]));
  const builtIn = DEFAULT_PAGES.map((p) => view(p.slug, (bySlug.get(p.slug) as unknown as Record<string, unknown>) ?? null));
  const custom = docs.filter((d) => !DEFAULT_PAGES.some((p) => p.slug === d.slug)).map((d) => view(d.slug, d as unknown as Record<string, unknown>));
  return [...builtIn, ...custom];
};

export const getPageAdmin = async (slugRaw: string) => {
  const slug = assertSlug(slugRaw);
  const doc = await Page.findOne({ slug });
  if (!doc && !DEFAULT_PAGES.some((p) => p.slug === slug)) throw new AppError('Page not found', 404);
  return view(slug, doc);
};

export const savePage = async (
  slugRaw: string,
  input: { title: string; body: string; metaTitle?: string; metaDescription?: string; isPublished: boolean },
  actorId: string
) => {
  const slug = assertSlug(slugRaw);
  const doc = await Page.findOneAndUpdate(
    { slug },
    { $set: { ...input, updatedBy: new Types.ObjectId(actorId) } },
    { returnDocument: 'after', upsert: true, runValidators: true }
  );
  publicCache.invalidate();
  return view(slug, doc);
};

/** Storefront (GET /pages/:slug): published pages only. */
export const getPublicPage = async (slugRaw: string) => {
  const slug = assertSlug(slugRaw);
  const page = await publicCache.wrap(`page:${slug}`, async () => {
    const doc = await Page.findOne({ slug, isPublished: true }).lean();
    if (!doc) return null;
    const { updatedBy: _u, ...rest } = doc;
    return { ...rest, path: `/${slug}` };
  });
  if (!page) throw new AppError('Page not found', 404);
  return page;
};

// ---------------------------------------------------------------------------
// FAQ
// ---------------------------------------------------------------------------

export const listFaqsAdmin = async (q: { search?: string; category?: string; isActive?: boolean }) => {
  const filter: Record<string, unknown> = {};
  if (q.category) filter.category = q.category;
  if (q.isActive !== undefined) filter.isActive = q.isActive;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ question: re }, { answer: re }];
  }
  return Faq.find(filter).sort({ displayOrder: 1, createdAt: 1 });
};

export const createFaq = async (input: Partial<IFaq>, actorId: string) => {
  const faq = await Faq.create({ ...input, createdBy: actorId, updatedBy: actorId });
  publicCache.invalidate();
  return faq;
};

export const updateFaq = async (id: string, input: Record<string, unknown>, actorId: string) => {
  const faq = await Faq.findById(id);
  if (!faq) throw new AppError('FAQ not found', 404);
  for (const [k, v] of Object.entries(input)) {
    if (v !== undefined) (faq as unknown as Record<string, unknown>)[k] = v === null ? undefined : v;
  }
  faq.updatedBy = new Types.ObjectId(actorId);
  await faq.save();
  publicCache.invalidate();
  return faq;
};

export const deleteFaq = async (id: string): Promise<void> => {
  const res = await Faq.deleteOne({ _id: id });
  if (res.deletedCount === 0) throw new AppError('FAQ not found', 404);
  publicCache.invalidate();
};

/** Storefront (GET /faqs): active questions, optionally one category. */
export const publicFaqs = (category?: string) =>
  publicCache.wrap(`faqs:${category ?? ''}`, () =>
    Faq.find({ isActive: true, ...(category ? { category } : {}) })
      .sort({ displayOrder: 1, createdAt: 1 })
      .select('question answer category displayOrder')
      .lean()
  );

export const _clearPageCache = (): void => publicCache.invalidate();
