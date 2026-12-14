import { QueryFilter, Model, SortOrder, Types } from 'mongoose';
import { Product, IProduct } from '../models/product.model';
import {
  Deal,
  IDeal,
  Look,
  ILook,
  BlogPost,
  IBlogPost,
  Testimonial,
  ITestimonial,
  InstagramPost,
  IInstagramPost,
  TestimonialType,
} from '../models/content.models';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { uniqueSlug } from '../utils/slug';
import { roundMoney } from '../utils/orderNumbers';
import { pageParams, paginated, Paginated } from '../utils/query';
import type {
  CreateDealInput,
  UpdateDealInput,
  CreateLookInput,
  UpdateLookInput,
  CreateBlogPostInput,
  UpdateBlogPostInput,
} from '../schemas/content.schemas';

const oid = (id?: string) => (id ? new Types.ObjectId(id) : undefined);

// ---------------------------------------------------------------------------
// Shared CRUD for admin-managed content
// ---------------------------------------------------------------------------

export interface ReorderItem {
  id: string;
  displayOrder: number;
}

export interface AdminListQuery {
  search?: string;
  isActive?: boolean;
  page?: number;
  limit?: number;
}

/** create / get / list / update / delete / reorder for one content collection. */
const contentCrud = <T extends object>(
  model: Model<T>,
  label: string,
  searchFields: string[]
) => {
  const notFound = () => new AppError(`${label} not found`, 404);

  const get = async (id: string) => {
    const doc = await model.findById(id);
    if (!doc) throw notFound();
    return doc;
  };

  return {
    get,

    // `new model(doc).save()` is what Model.create() does for a single doc; it
    // accepts the validated request body (string ids etc.) that Mongoose casts.
    create: (input: object, actorId?: string) =>
      new model({ ...input, createdBy: oid(actorId), updatedBy: oid(actorId) }).save(),

    list: async (
      q: AdminListQuery,
      extra: QueryFilter<T> = {},
      sort: Record<string, SortOrder> = { displayOrder: 1, createdAt: -1 }
    ): Promise<Paginated<unknown>> => {
      const { page, pageSize, skip } = pageParams(q.page, q.limit);
      const filter: QueryFilter<T> = { ...extra };
      if (typeof q.isActive === 'boolean') (filter as Record<string, unknown>).isActive = q.isActive;
      if (q.search) {
        const re = new RegExp(escapeRegex(q.search), 'i');
        filter.$or = searchFields.map((f) => ({ [f]: re })) as QueryFilter<T>[];
      }
      const [items, total] = await Promise.all([
        model.find(filter).sort(sort).skip(skip).limit(pageSize),
        model.countDocuments(filter),
      ]);
      return paginated(items, total, page, pageSize);
    },

    update: async (id: string, input: object, actorId?: string) => {
      const doc = await get(id);
      doc.set({ ...input, updatedBy: oid(actorId) });
      await doc.save();
      return doc;
    },

    remove: async (id: string): Promise<void> => {
      const res = await model.deleteOne({ _id: id } as QueryFilter<T>);
      if (res.deletedCount === 0) throw notFound();
    },

    reorder: async (items: ReorderItem[]): Promise<number> => {
      const res = await model.bulkWrite(
        items.map((it) => ({
          updateOne: {
            filter: { _id: new Types.ObjectId(it.id) } as QueryFilter<T>,
            update: { $set: { displayOrder: it.displayOrder } },
          },
        })) as Parameters<typeof model.bulkWrite>[0]
      );
      return res.modifiedCount ?? 0;
    },
  };
};

// ---------------------------------------------------------------------------
// Product cards (live price / stock for storefront content)
// ---------------------------------------------------------------------------

const CARD_FIELDS =
  'productName slug thumbnail images regularPrice salePrice stockQuantity lowStockThreshold isActive isPublished isDeleted averageRating reviewCount';

const isSellable = (p: IProduct | null | undefined): p is IProduct =>
  !!p && !p.isDeleted && p.isActive && p.isPublished;

export const toProductCard = (p: IProduct) => {
  const price = typeof p.salePrice === 'number' && p.salePrice > 0 ? p.salePrice : p.regularPrice;
  return {
    _id: p._id,
    productName: p.productName,
    slug: p.slug,
    thumbnail: p.thumbnail ?? p.images?.[0]?.url ?? null,
    regularPrice: p.regularPrice,
    salePrice: p.salePrice ?? null,
    price,
    discountPercent:
      p.regularPrice > 0 && price < p.regularPrice
        ? Math.round(((p.regularPrice - price) / p.regularPrice) * 100)
        : 0,
    inStock: p.stockQuantity > 0,
    stockQuantity: p.stockQuantity,
    averageRating: p.averageRating ?? 0,
    reviewCount: p.reviewCount ?? 0,
  };
};

const assertProductsExist = async (ids: string[]): Promise<void> => {
  if (!ids.length) return;
  const unique = [...new Set(ids)];
  const found = await Product.countDocuments({ _id: { $in: unique }, isDeleted: false });
  if (found !== unique.length) {
    throw new AppError('One or more products do not exist', 400);
  }
};

// ---------------------------------------------------------------------------
// Deal of the Day
// ---------------------------------------------------------------------------

export const deals = contentCrud(Deal, 'Deal', ['title', 'badgeText']);

export type DealStatus = 'active' | 'upcoming' | 'expired';

const dealStatusFilter = (status: DealStatus, now = new Date()): QueryFilter<IDeal> => {
  if (status === 'upcoming') return { startsAt: { $gt: now } };
  if (status === 'expired') return { endsAt: { $lte: now } };
  return { startsAt: { $lte: now }, endsAt: { $gt: now } };
};

export const createDeal = async (input: CreateDealInput, actorId?: string) => {
  await assertProductsExist([input.product]);
  return deals.create({ ...input, startsAt: input.startsAt ?? new Date() }, actorId);
};

export const updateDeal = async (id: string, input: UpdateDealInput, actorId?: string) => {
  const current = await deals.get(id);
  if (input.product) await assertProductsExist([input.product]);
  const startsAt = input.startsAt ?? current.startsAt;
  const endsAt = input.endsAt ?? current.endsAt;
  if (startsAt >= endsAt) throw new AppError('endsAt must be after startsAt', 400);
  return deals.update(id, input, actorId);
};

export const listDealsAdmin = (q: AdminListQuery & { status?: DealStatus }) =>
  deals.list(q, q.status ? dealStatusFilter(q.status) : {});

export const getDealAdmin = async (id: string) =>
  (await deals.get(id)).populate('product', 'productName slug regularPrice salePrice stockQuantity');

/** Running deals with live product data; hides deals whose product can't be bought. */
export const listActiveDeals = async (limit = 5) => {
  const now = new Date();
  const rows = await Deal.find({ isActive: true, ...dealStatusFilter('active', now) })
    .sort({ displayOrder: 1, endsAt: 1 })
    .limit(Math.min(20, Math.max(1, limit)))
    .populate<{ product: IProduct }>('product', CARD_FIELDS);
  return rows
    .filter((d) => isSellable(d.product))
    .map((d) => ({
      _id: d._id,
      title: d.title,
      description: d.description,
      badgeText: d.badgeText,
      image: d.image ?? d.product.thumbnail ?? d.product.images?.[0]?.url ?? null,
      startsAt: d.startsAt,
      endsAt: d.endsAt,
      secondsRemaining: Math.max(0, Math.floor((d.endsAt.getTime() - now.getTime()) / 1000)),
      product: toProductCard(d.product),
    }));
};

// ---------------------------------------------------------------------------
// Shop the Look
// ---------------------------------------------------------------------------

export const looks = contentCrud(Look, 'Look', ['title', 'tag', 'description']);

export const createLook = async (input: CreateLookInput, actorId?: string) => {
  await assertProductsExist(input.products);
  return looks.create(input, actorId);
};

export const updateLook = async (id: string, input: UpdateLookInput, actorId?: string) => {
  if (input.products) await assertProductsExist(input.products);
  return looks.update(id, input, actorId);
};

export const getLookAdmin = async (id: string) =>
  (await looks.get(id)).populate('products', 'productName slug regularPrice salePrice stockQuantity');

/** Active looks with live product cards; `fromPrice` is the cheapest item in the look. */
export const listPublicLooks = async (layout?: ILook['layout']) => {
  const filter: QueryFilter<ILook> = { isActive: true };
  if (layout) filter.layout = layout;
  const rows = await Look.find(filter)
    .sort({ displayOrder: 1, createdAt: -1 })
    .populate<{ products: IProduct[] }>('products', CARD_FIELDS);
  return rows.map((l) => {
    const products = l.products.filter(isSellable).map(toProductCard);
    return {
      _id: l._id,
      title: l.title,
      tag: l.tag,
      description: l.description,
      image: l.image ?? products[0]?.thumbnail ?? null,
      link: l.link ?? '/shop',
      accent: l.accent,
      layout: l.layout,
      fromPrice: products.length ? roundMoney(Math.min(...products.map((p) => p.price))) : null,
      products,
    };
  });
};

// ---------------------------------------------------------------------------
// Blog
// ---------------------------------------------------------------------------

export const blogPosts = contentCrud(BlogPost, 'Blog post', ['title', 'excerpt', 'tag', 'author']);

const WORDS_PER_MINUTE = 200;
const readMinutes = (post: { title?: string; excerpt?: string; sections?: { heading: string; content: string; tip?: string }[] }) => {
  const text = [post.title, post.excerpt, ...(post.sections ?? []).flatMap((s) => [s.heading, s.content, s.tip])]
    .filter(Boolean)
    .join(' ');
  return Math.max(1, Math.ceil(text.split(/\s+/).filter(Boolean).length / WORDS_PER_MINUTE));
};

const blogSlugTaken = (excludeId?: string) => async (slug: string) =>
  (await BlogPost.exists({ slug, ...(excludeId ? { _id: { $ne: excludeId } } : {}) })) !== null;

export const createBlogPost = async (input: CreateBlogPostInput, actorId?: string) => {
  await assertProductsExist(input.recommendedProducts);
  if (input.slug && (await blogSlugTaken()(input.slug.toLowerCase()))) {
    throw new AppError('Slug already in use', 409);
  }
  const slug = input.slug?.toLowerCase() ?? (await uniqueSlug(input.title, blogSlugTaken()));
  return blogPosts.create(
    {
      ...input,
      slug,
      readMinutes: readMinutes(input),
      publishedAt: input.isPublished ? input.publishedAt ?? new Date() : input.publishedAt ?? null,
    },
    actorId
  );
};

export const updateBlogPost = async (id: string, input: UpdateBlogPostInput, actorId?: string) => {
  const current = await blogPosts.get(id);
  if (input.recommendedProducts) await assertProductsExist(input.recommendedProducts);
  const patch: Record<string, unknown> = { ...input };
  if (input.slug) {
    const slug = input.slug.toLowerCase();
    if (await blogSlugTaken(id)(slug)) throw new AppError('Slug already in use', 409);
    patch.slug = slug;
  }
  if (input.title || input.excerpt || input.sections) {
    patch.readMinutes = readMinutes({
      title: input.title ?? current.title,
      excerpt: input.excerpt ?? current.excerpt,
      sections: input.sections ?? current.sections,
    });
  }
  // First publish stamps the date unless one was given.
  if (input.isPublished && !current.publishedAt && input.publishedAt === undefined) {
    patch.publishedAt = new Date();
  }
  return blogPosts.update(id, patch, actorId);
};

export const listBlogAdmin = (q: AdminListQuery & { isPublished?: boolean }) =>
  blogPosts.list(
    q,
    typeof q.isPublished === 'boolean' ? { isPublished: q.isPublished } : {},
    { createdAt: -1 }
  );

const publishedFilter = (): QueryFilter<IBlogPost> => ({
  isPublished: true,
  $or: [{ publishedAt: null }, { publishedAt: { $lte: new Date() } }],
});

/** Published posts for the blog page and home "Health Tips" (no article body). */
export const listPublicBlog = async (q: {
  tag?: string;
  featured?: boolean;
  search?: string;
  page?: number;
  limit?: number;
}) => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit, 50);
  const filter: QueryFilter<IBlogPost> = publishedFilter();
  if (q.tag) filter.tag = new RegExp(`^${escapeRegex(q.tag)}$`, 'i');
  if (q.featured) filter.isFeatured = true;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$and = [{ $or: [{ title: re }, { excerpt: re }, { tag: re }] }];
  }
  const [items, total] = await Promise.all([
    BlogPost.find(filter)
      .sort({ isFeatured: -1, publishedAt: -1, createdAt: -1 })
      .skip(skip)
      .limit(pageSize)
      .select('-sections -recommendedProducts -createdBy -updatedBy'),
    BlogPost.countDocuments(filter),
  ]);
  return paginated(items, total, page, pageSize);
};

export const getPublicBlogPost = async (slug: string) => {
  const post = await BlogPost.findOne({ slug: slug.toLowerCase(), ...publishedFilter() })
    .select('-createdBy -updatedBy')
    .populate<{ recommendedProducts: IProduct[] }>('recommendedProducts', CARD_FIELDS);
  if (!post) throw new AppError('Blog post not found', 404);
  const json = post.toJSON() as Record<string, unknown>;
  json.recommendedProducts = post.recommendedProducts.filter(isSellable).map(toProductCard);
  return json;
};

// ---------------------------------------------------------------------------
// Testimonials & Instagram
// ---------------------------------------------------------------------------

export const testimonials = contentCrud(Testimonial, 'Testimonial', ['name', 'role', 'quote']);

export const listPublicTestimonials = (type?: TestimonialType): Promise<ITestimonial[]> =>
  Testimonial.find({ isActive: true, ...(type ? { type } : {}) })
    .sort({ displayOrder: 1, createdAt: -1 })
    .select('-createdBy -updatedBy');

export const instagramPosts = contentCrud(InstagramPost, 'Instagram post', ['caption', 'link']);

export const listPublicInstagramPosts = (limit = 12): Promise<IInstagramPost[]> =>
  InstagramPost.find({ isActive: true })
    .sort({ displayOrder: 1, createdAt: -1 })
    .limit(Math.min(50, Math.max(1, limit)))
    .select('-createdBy -updatedBy');
