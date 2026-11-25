import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { Banner } from '../src/models/banner.model';
import { Product } from '../src/models/product.model';
import { MediaAsset } from '../src/models/mediaAsset.model';
import { Deal, Look, BlogPost, Testimonial, InstagramPost } from '../src/models/content.models';
import { Review } from '../src/models/review.model';
import { NewsletterSubscriber } from '../src/models/newsletterSubscriber.model';
import { safeDeleteUpload } from '../src/middlewares/upload';
import {
  sentNewsletterEmails,
  _resetNewsletterMailboxForTests,
} from '../src/services/mailer.service';
import {
  initOrderModels,
  clearOrderModels,
  seedUser,
  seedProduct,
  buyNow,
  deliverOrder,
  TestUser,
} from './orderHelpers';

const api = '/api/v1';
const CONTENT_MODELS = [Banner, Deal, Look, BlogPost, Testimonial, InstagramPost, Review, NewsletterSubscriber];

let admin: TestUser;
let manager: TestUser;
let customer: TestUser;

beforeAll(async () => {
  await connectDB();
  await initOrderModels();
  await Promise.all(CONTENT_MODELS.map((m) => (m as unknown as { init: () => Promise<unknown> }).init()));
});
afterAll(async () => {
  await disconnectDB();
});
beforeEach(async () => {
  await clearOrderModels();
  await Promise.all(CONTENT_MODELS.map((m) => (m as unknown as { deleteMany: (f: object) => Promise<unknown> }).deleteMany({})));
  _resetNewsletterMailboxForTests();
  [admin, manager, customer] = await Promise.all([seedUser('admin'), seedUser('manager'), seedUser()]);
});

const inDays = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString();

describe('Promo banners (banner placement)', () => {
  it('separates hero and promo banners; old banners without a placement stay hero', async () => {
    await Banner.collection.insertOne({ title: 'Legacy hero', isActive: true, isPublished: true, displayOrder: 0, overlayOpacity: 0, textAlignment: 'center' });
    const promo = await request(app)
      .post(`${api}/admin/banners`)
      .set(admin.auth)
      .send({ title: 'Save More on Top Brands', subtitle: 'Exclusive Offers', placement: 'promo', badgeText: 'UP TO 30% OFF', accent: 'emerald', buttonText: 'Explore Offers', buttonLink: '/shop?category=specials', isPublished: true });
    expect(promo.status).toBe(201);
    expect(promo.body.data).toMatchObject({ placement: 'promo', badgeText: 'UP TO 30% OFF' });

    const hero = await request(app).get(`${api}/banners/active`);
    expect(hero.body.data.map((b: { title: string }) => b.title)).toEqual(['Legacy hero']);
    const promos = await request(app).get(`${api}/banners/active?placement=promo`);
    expect(promos.body.data.map((b: { title: string }) => b.title)).toEqual(['Save More on Top Brands']);
    expect((await request(app).get(`${api}/banners/active?placement=sidebar`)).status).toBe(400);

    const adminList = await request(app).get(`${api}/admin/banners?placement=promo`).set(admin.auth);
    expect(adminList.body.data.total).toBe(1);
  });
});

describe('Deal of the Day', () => {
  it('supports full CRUD and serves the live product price with a countdown', async () => {
    const product = await seedProduct({ regularPrice: 7000, salePrice: 5499 });
    const create = await request(app)
      .post(`${api}/admin/deals`)
      .set(admin.auth)
      .send({ product: product._id.toString(), title: 'Advanced Whitening Kit', badgeText: 'Up to 25% Off Today', endsAt: inDays(2) });
    expect(create.status).toBe(201);
    const id = create.body.data._id;

    const pub = await request(app).get(`${api}/deals/active`);
    expect(pub.status).toBe(200);
    expect(pub.body.data[0]).toMatchObject({ title: 'Advanced Whitening Kit', product: { price: 5499, regularPrice: 7000, discountPercent: 21 } });
    expect(pub.body.data[0].secondsRemaining).toBeGreaterThan(170_000);

    // Price change on the product shows immediately.
    await Product.updateOne({ _id: product._id }, { salePrice: 4999 });
    expect((await request(app).get(`${api}/deals/active`)).body.data[0].product.price).toBe(4999);

    const upd = await request(app).patch(`${api}/admin/deals/${id}`).set(admin.auth).send({ badgeText: 'Last day!' });
    expect(upd.body.data.badgeText).toBe('Last day!');
    expect((await request(app).get(`${api}/admin/deals/${id}`).set(admin.auth)).body.data.product.productName).toBe(product.productName);
    expect((await request(app).get(`${api}/admin/deals?status=active`).set(admin.auth)).body.data.total).toBe(1);

    expect((await request(app).delete(`${api}/admin/deals/${id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/deals/active`)).body.data).toHaveLength(0);
    expect((await request(app).get(`${api}/admin/deals/${id}`).set(admin.auth)).status).toBe(404);
  });

  it('hides expired deals and deals for unpublished products; validates input', async () => {
    const live = await seedProduct();
    const hidden = await seedProduct({ isPublished: false });
    await Deal.create({ product: live._id, title: 'Expired', startsAt: new Date(Date.now() - 2e8), endsAt: new Date(Date.now() - 1e3) });
    await Deal.create({ product: hidden._id, title: 'Hidden product', endsAt: new Date(Date.now() + 1e8) });
    expect((await request(app).get(`${api}/deals/active`)).body.data).toHaveLength(0);

    const badDates = await request(app).post(`${api}/admin/deals`).set(admin.auth).send({ product: live._id.toString(), title: 'Bad', startsAt: inDays(3), endsAt: inDays(1) });
    expect(badDates.status).toBe(400);
    const noProduct = await request(app).post(`${api}/admin/deals`).set(admin.auth).send({ product: '674000000000000000000000', title: 'Ghost', endsAt: inDays(1) });
    expect(noProduct.status).toBe(400);
    expect((await request(app).post(`${api}/admin/deals`).set(customer.auth).send({})).status).toBe(403);
    expect((await request(app).get(`${api}/admin/deals`).set(manager.auth)).status).toBe(403);
    expect((await request(app).get(`${api}/admin/deals`)).status).toBe(401);
  });
});

describe('Shop the Look', () => {
  it('supports CRUD + reorder and computes "from" price from live products', async () => {
    const a = await seedProduct({ regularPrice: 900, salePrice: 749 });
    const b = await seedProduct({ regularPrice: 1200, salePrice: undefined });
    const off = await seedProduct({ isActive: false, regularPrice: 10 });
    const feature = await request(app).post(`${api}/admin/looks`).set(admin.auth).send({
      title: 'The Whitening Starter Edit', tag: "Editor's Pick", description: 'Three items. Fourteen days.', layout: 'feature',
      products: [a._id.toString(), b._id.toString(), off._id.toString()], link: '/shop?category=teeth-whitening',
    });
    expect(feature.status).toBe(201);
    const tile = await request(app).post(`${api}/admin/looks`).set(admin.auth).send({ title: 'Daily Brush + Rinse', tag: 'Morning', displayOrder: 1 });

    const pub = await request(app).get(`${api}/looks`);
    expect(pub.body.data).toHaveLength(2);
    expect(pub.body.data[0]).toMatchObject({ title: 'The Whitening Starter Edit', fromPrice: 749, layout: 'feature' });
    expect(pub.body.data[0].products).toHaveLength(2); // inactive product hidden
    expect((await request(app).get(`${api}/looks?layout=tile`)).body.data).toHaveLength(1);

    await request(app).patch(`${api}/admin/looks/reorder`).set(admin.auth).send({ items: [{ id: tile.body.data._id, displayOrder: 0 }, { id: feature.body.data._id, displayOrder: 5 }] });
    expect((await request(app).get(`${api}/looks`)).body.data[0].title).toBe('Daily Brush + Rinse');

    const upd = await request(app).patch(`${api}/admin/looks/${tile.body.data._id}`).set(admin.auth).send({ isActive: false });
    expect(upd.status).toBe(200);
    expect((await request(app).get(`${api}/looks`)).body.data).toHaveLength(1);
    expect((await request(app).delete(`${api}/admin/looks/${feature.body.data._id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/admin/looks`).set(admin.auth)).body.data.total).toBe(1);
  });
});

describe('Blog / Health Tips', () => {
  const post = {
    title: 'Brushing Right: The 2x2 Rule',
    tag: 'Daily Habits',
    excerpt: 'Twice a day, two minutes each time.',
    author: 'Dr. Farhana Islam',
    authorRole: 'BDS, Dental Surgeon',
    coverImage: '/images/products/p04.png',
    sections: [{ heading: 'What is the 2x2 rule?', content: 'Brush twice a day for two minutes. '.repeat(120), tip: 'Use a timer.' }],
  };

  it('keeps drafts private, publishes with auto slug and read time, supports CRUD', async () => {
    const product = await seedProduct();
    const create = await request(app).post(`${api}/admin/blog`).set(admin.auth).send({ ...post, recommendedProducts: [product._id.toString()] });
    expect(create.status).toBe(201);
    expect(create.body.data).toMatchObject({ slug: 'brushing-right-the-2x2-rule', isPublished: false });
    expect(create.body.data.readMinutes).toBeGreaterThanOrEqual(4);
    const id = create.body.data._id;

    expect((await request(app).get(`${api}/blog`)).body.data.total).toBe(0);
    expect((await request(app).get(`${api}/blog/brushing-right-the-2x2-rule`)).status).toBe(404);

    const pub = await request(app).patch(`${api}/admin/blog/${id}`).set(admin.auth).send({ isPublished: true, isFeatured: true });
    expect(pub.body.data.publishedAt).toBeTruthy();

    const list = await request(app).get(`${api}/blog?tag=daily habits&limit=3`);
    expect(list.body.data.total).toBe(1);
    expect(list.body.data.items[0].sections).toBeUndefined();
    const one = await request(app).get(`${api}/blog/brushing-right-the-2x2-rule`);
    expect(one.body.data.sections[0].tip).toBe('Use a timer.');
    expect(one.body.data.recommendedProducts[0].price).toBe(8);

    const dup = await request(app).post(`${api}/admin/blog`).set(admin.auth).send({ ...post, slug: 'brushing-right-the-2x2-rule' });
    expect(dup.status).toBe(409);
    const second = await request(app).post(`${api}/admin/blog`).set(admin.auth).send(post);
    expect(second.body.data.slug).toBe('brushing-right-the-2x2-rule-2');

    expect((await request(app).get(`${api}/admin/blog?isPublished=false`).set(admin.auth)).body.data.total).toBe(1);
    expect((await request(app).delete(`${api}/admin/blog/${id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/blog/brushing-right-the-2x2-rule`)).status).toBe(404);
  });
});

describe('Testimonials & Instagram', () => {
  it('manages testimonials and only shows active ones', async () => {
    const t = await request(app).post(`${api}/admin/testimonials`).set(admin.auth).send({
      type: 'expert', name: 'Dr. Farhana Islam', role: 'BDS · Oral Health Specialist',
      quote: 'Oral health is the foundation of overall well-being.', image: '/images/doctor.png', isVerified: true,
    });
    expect(t.status).toBe(201);
    await request(app).post(`${api}/admin/testimonials`).set(admin.auth).send({ name: 'Rahim', quote: 'Fast delivery, genuine products.', isActive: false });

    expect((await request(app).get(`${api}/testimonials`)).body.data).toHaveLength(1);
    expect((await request(app).get(`${api}/testimonials?type=expert`)).body.data[0].name).toBe('Dr. Farhana Islam');
    expect((await request(app).get(`${api}/testimonials?type=robot`)).status).toBe(400);

    const upd = await request(app).patch(`${api}/admin/testimonials/${t.body.data._id}`).set(admin.auth).send({ rating: 4 });
    expect(upd.body.data.rating).toBe(4);
    expect((await request(app).patch(`${api}/admin/testimonials/${t.body.data._id}`).set(admin.auth).send({})).status).toBe(400);
    expect((await request(app).delete(`${api}/admin/testimonials/${t.body.data._id}`).set(admin.auth)).status).toBe(200);
  });

  it('manages Instagram posts with ordering', async () => {
    const ids: string[] = [];
    for (const n of [1, 2, 3]) {
      const r = await request(app).post(`${api}/admin/instagram-posts`).set(admin.auth).send({ image: `/images/products/p0${n}.png`, link: `https://www.instagram.com/p/post${n}/`, displayOrder: n });
      expect(r.status).toBe(201);
      ids.push(r.body.data._id);
    }
    const bad = await request(app).post(`${api}/admin/instagram-posts`).set(admin.auth).send({ image: 'not a url' });
    expect(bad.status).toBe(400);

    await request(app).patch(`${api}/admin/instagram-posts/reorder`).set(admin.auth).send({ items: [{ id: ids[2], displayOrder: 0 }] });
    const pub = await request(app).get(`${api}/instagram-posts?limit=2`);
    expect(pub.body.data).toHaveLength(2);
    expect(pub.body.data[0]._id).toBe(ids[2]);
    expect((await request(app).get(`${api}/admin/instagram-posts/${ids[0]}`).set(admin.auth)).body.data.link).toContain('post1');
    expect((await request(app).delete(`${api}/admin/instagram-posts/${ids[0]}`).set(admin.auth)).status).toBe(200);
  });

  it('accepts content image uploads from admins only', async () => {
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
    const up = await request(app).post(`${api}/admin/uploads/content`).set(admin.auth).attach('file', png, 'cover.png');
    expect(up.status).toBe(201);
    expect(up.body.data.url).toMatch(/^\/uploads\/content\//);
    expect((await request(app).post(`${api}/admin/uploads/content`).set(customer.auth).attach('file', png, 'x.png')).status).toBe(403);
    const asset = await MediaAsset.findById(up.body.data.id);
    await safeDeleteUpload(asset!.path);
    await asset!.deleteOne();
  });
});

describe('Product reviews', () => {
  it('moderates non-buyers, auto-publishes verified buyers, and keeps product ratings in sync', async () => {
    const product = await seedProduct({ stockQuantity: 10 });
    const pid = product._id.toString();

    // Non-buyer: pending, invisible until approved.
    const r1 = await request(app).post(`${api}/products/${pid}/reviews`).set(customer.auth).send({ rating: 3, comment: 'Decent brush, a bit hard.' });
    expect(r1.status).toBe(201);
    expect(r1.body.data).toMatchObject({ status: 'pending', isVerifiedPurchase: false });
    expect((await request(app).get(`${api}/products/${product.slug}/reviews`)).body.data.total).toBe(0);
    expect((await request(app).post(`${api}/products/${pid}/reviews`).set(customer.auth).send({ rating: 5, comment: 'Second try!' })).status).toBe(409);

    // Verified buyer: published immediately.
    const buyer = await seedUser();
    const order = await buyNow(buyer, pid, 1);
    await deliverOrder(admin, order.body.data._id);
    const r2 = await request(app).post(`${api}/products/${product.slug}/reviews`).set(buyer.auth).send({ rating: 5, title: 'Love it', comment: 'Gentle on my gums.' });
    expect(r2.body.data).toMatchObject({ status: 'approved', isVerifiedPurchase: true });
    expect((await Product.findById(pid))).toMatchObject({ averageRating: 5, reviewCount: 1 });

    // Manager approves + features the pending one.
    const mod = await request(app).patch(`${api}/admin/reviews/${r1.body.data._id}`).set(manager.auth).send({ status: 'approved', isFeatured: true, adminReply: 'Thanks for the feedback!' });
    expect(mod.status).toBe(200);
    expect((await Product.findById(pid))).toMatchObject({ averageRating: 4, reviewCount: 2 });

    const list = await request(app).get(`${api}/products/${pid}/reviews?sort=highest`);
    expect(list.body.data.items[0].rating).toBe(5);
    expect(list.body.data.items[0].user).toBeUndefined();
    expect(list.body.data.summary).toMatchObject({ averageRating: 4, totalReviews: 2, distribution: { 3: 1, 5: 1 } });

    expect((await request(app).get(`${api}/reviews/featured`)).body.data[0].adminReply).toBe('Thanks for the feedback!');
    expect((await request(app).get(`${api}/reviews/summary`)).body.data).toMatchObject({ averageRating: 4, totalReviews: 2 });

    // Owners edit / delete their own; others cannot.
    expect((await request(app).patch(`${api}/reviews/${r2.body.data._id}`).set(customer.auth).send({ rating: 1 })).status).toBe(404);
    const edit = await request(app).patch(`${api}/reviews/${r2.body.data._id}`).set(buyer.auth).send({ rating: 4 });
    expect(edit.body.data.status).toBe('approved');
    expect((await Product.findById(pid))!.averageRating).toBe(3.5);
    const editNonBuyer = await request(app).patch(`${api}/reviews/${r1.body.data._id}`).set(customer.auth).send({ comment: 'Changed my mind.' });
    expect(editNonBuyer.body.data).toMatchObject({ status: 'pending', isFeatured: false });
    expect((await request(app).get(`${api}/reviews/my-reviews`).set(customer.auth)).body.data.total).toBe(1);

    expect((await request(app).delete(`${api}/reviews/${r2.body.data._id}`).set(buyer.auth)).status).toBe(200);
    expect((await Product.findById(pid))).toMatchObject({ averageRating: 0, reviewCount: 0 });

    expect((await request(app).get(`${api}/admin/reviews?status=pending`).set(admin.auth)).body.data.total).toBe(1);
    expect((await request(app).get(`${api}/admin/reviews`).set(customer.auth)).status).toBe(403);
    expect((await request(app).delete(`${api}/admin/reviews/${r1.body.data._id}`).set(admin.auth)).status).toBe(200);
  });

  it('validates reviews and refuses featuring unapproved ones', async () => {
    const product = await seedProduct();
    const pid = product._id.toString();
    expect((await request(app).post(`${api}/products/${pid}/reviews`).send({ rating: 5, comment: 'Anonymous review' })).status).toBe(401);
    expect((await request(app).post(`${api}/products/${pid}/reviews`).set(customer.auth).send({ rating: 6, comment: 'Too many stars' })).status).toBe(400);
    expect((await request(app).post(`${api}/products/no-such-product/reviews`).set(customer.auth).send({ rating: 5, comment: 'Ghost product' })).status).toBe(404);
    const r = await request(app).post(`${api}/products/${pid}/reviews`).set(customer.auth).send({ rating: 5, comment: 'Pending one' });
    expect((await request(app).patch(`${api}/admin/reviews/${r.body.data._id}`).set(admin.auth).send({ isFeatured: true })).status).toBe(400);
  });
});

describe('Newsletter', () => {
  it('subscribes, sends a welcome email, and unsubscribes by link', async () => {
    const sub = await request(app).post(`${api}/newsletter/subscribe`).send({ email: 'Nusrat@Example.com', name: 'Nusrat', source: 'home' });
    expect(sub.status).toBe(201);
    expect(sentNewsletterEmails).toHaveLength(1);
    expect(sentNewsletterEmails[0].to).toBe('nusrat@example.com');

    const again = await request(app).post(`${api}/newsletter/subscribe`).send({ email: 'nusrat@example.com' });
    expect(again.status).toBe(200);
    expect(sentNewsletterEmails).toHaveLength(1);

    const token = new URL(sentNewsletterEmails[0].unsubscribeUrl).searchParams.get('token')!;
    const page = await request(app).get(`${api}/newsletter/unsubscribe?token=${token}`);
    expect(page.status).toBe(200);
    expect(page.text).toContain('You have been unsubscribed');
    expect((await NewsletterSubscriber.findOne({ email: 'nusrat@example.com' }))!.status).toBe('unsubscribed');
    expect((await request(app).get(`${api}/newsletter/unsubscribe?token=bogus`)).status).toBe(404);

    // Re-subscribing works and issues a fresh link; the old one is dead.
    expect((await request(app).post(`${api}/newsletter/subscribe`).send({ email: 'nusrat@example.com' })).status).toBe(200);
    expect(sentNewsletterEmails).toHaveLength(2);
    expect((await request(app).post(`${api}/newsletter/unsubscribe`).send({ token })).status).toBe(404);
    const token2 = new URL(sentNewsletterEmails[1].unsubscribeUrl).searchParams.get('token')!;
    expect((await request(app).post(`${api}/newsletter/unsubscribe`).send({ token: token2 })).status).toBe(200);

    expect((await request(app).post(`${api}/newsletter/subscribe`).send({ email: 'not-an-email' })).status).toBe(400);
  });

  it('gives admins list, add, edit, delete and CSV export', async () => {
    await request(app).post(`${api}/newsletter/subscribe`).send({ email: 'a@example.com' });
    const add = await request(app).post(`${api}/admin/newsletter`).set(admin.auth).send({ email: 'b@example.com', name: '=HYPERLINK("x")' });
    expect(add.status).toBe(201);
    expect(add.body.data.unsubscribeTokenHash).toBeUndefined();
    expect(sentNewsletterEmails).toHaveLength(1); // admin-added: no welcome email

    const list = await request(app).get(`${api}/admin/newsletter?status=subscribed`).set(admin.auth);
    expect(list.body.data).toMatchObject({ total: 2, counts: { subscribed: 2, unsubscribed: 0 } });

    const upd = await request(app).patch(`${api}/admin/newsletter/${add.body.data._id}`).set(admin.auth).send({ status: 'unsubscribed' });
    expect(upd.body.data.status).toBe('unsubscribed');

    const csv = await request(app).get(`${api}/admin/newsletter/export`).set(admin.auth);
    expect(csv.headers['content-type']).toMatch(/text\/csv/);
    expect(csv.text.split('\n')[0]).toBe('email,name,status,source,subscribedAt,unsubscribedAt');
    expect(csv.text).toContain(`"'=HYPERLINK(""x"")"`); // formula neutralised

    expect((await request(app).delete(`${api}/admin/newsletter/${add.body.data._id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/admin/newsletter/${add.body.data._id}`).set(admin.auth)).status).toBe(404);
    expect((await request(app).get(`${api}/admin/newsletter`).set(customer.auth)).status).toBe(403);
  });
});
