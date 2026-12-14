/**
 * Replaces the product catalog with the newest N priced products from the
 * oralcarebd.com WooCommerce store (public Store API, no auth needed).
 *
 *   npm run import:oralcarebd              # dry run — prints the plan, writes nothing
 *   npm run import:oralcarebd -- --apply   # downloads images, HARD-deletes old products, inserts new ones
 *   IMPORT_COUNT=24 npm run import:oralcarebd -- --apply
 *
 * What --apply does:
 *  - downloads each product image into uploads/product/ and records a MediaAsset
 *  - upserts categories/brands by slug (reuses existing ones with the same name)
 *  - hard-deletes every existing product
 *  - inserts the imported products
 *  - repoints deals / looks / blog posts / promotions from each old product to the
 *    closest-named new product, or drops the reference when nothing matches
 *    (orders keep their own name/price snapshot, so they are left untouched)
 */
import fs from 'fs';
import path from 'path';
import mongoose, { Types } from 'mongoose';
import { connectDB, disconnectDB } from '../src/config/db';
import { Category } from '../src/models/category.model';
import { Brand } from '../src/models/brand.model';
import { Product } from '../src/models/product.model';
import { MediaAsset } from '../src/models/mediaAsset.model';
import { uploadRoot } from '../src/middlewares/upload';
import { User } from '../src/models/user.model';

const SOURCE = 'https://oralcarebd.com';
const COUNT = Number(process.env.IMPORT_COUNT ?? 16);
const APPLY = process.argv.includes('--apply');
const DEFAULT_STOCK = 20;
const UPLOAD_DIR = path.join(uploadRoot, 'product');

interface WcTerm { id: number; name: string; slug: string }
interface WcProduct {
  id: number;
  name: string;
  slug: string;
  sku: string;
  description: string;
  short_description: string;
  prices: { regular_price: string; sale_price: string; currency_minor_unit: number };
  images: { src: string; alt: string }[];
  categories: WcTerm[];
  brands?: WcTerm[];
  tags?: WcTerm[];
  is_in_stock: boolean;
}

// ---------- text helpers ----------

const decode = (s: string): string =>
  s
    .replace(/&#0*38;|&amp;/g, '&')
    .replace(/&#0*39;|&#8217;|&rsquo;|&apos;/g, '’')
    .replace(/&#8216;|&lsquo;/g, '‘')
    .replace(/&#8220;|&#8221;|&ldquo;|&rdquo;|&quot;/g, '"')
    .replace(/&#8211;|&ndash;/g, '–')
    .replace(/&#8212;|&mdash;/g, '—')
    .replace(/&nbsp;|&#160;/g, ' ')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));

const stripTags = (html: string): string => decode(html.replace(/<[^>]+>/g, ''));

const htmlToText = (html: string): string =>
  stripTags(
    html
      .replace(/<li[^>]*>/gi, '\n• ')
      .replace(/<br\s*\/?>/gi, '\n')
      .replace(/<\/(p|h\d|ul|ol|div)>/gi, '\n\n')
  )
    .split('\n')
    .map((l) => l.replace(/[ \t]+/g, ' ').trim())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

/** Bullet points, or — since the source mostly uses one <p> per bullet — short paragraphs without a full stop. */
const listItems = (html: string): string[] => {
  const grab = (re: RegExp) =>
    [...html.matchAll(re)].map((m) => stripTags(m[1]).replace(/\s+/g, ' ').trim()).filter(Boolean);
  const li = grab(/<li[^>]*>([\s\S]*?)<\/li>/gi);
  const items = li.length ? li : grab(/<p[^>]*>([\s\S]*?)<\/p>/gi).filter((t) => t.length <= 70 && !/[.:]$/.test(t));
  return [...new Set(items)].slice(0, 12);
};

const firstSentences = (text: string, max = 200): string => {
  const flat = text.replace(/•/g, '').replace(/\s+/g, ' ').trim();
  if (flat.length <= max) return flat;
  const cut = flat.slice(0, max);
  const stop = cut.lastIndexOf('. ');
  return stop > 60 ? cut.slice(0, stop + 1) : `${cut.slice(0, cut.lastIndexOf(' '))}…`;
};

const norm = (s: string): string => decode(s).toLowerCase().replace(/[^a-z0-9]/g, '');
const tokens = (s: string): Set<string> =>
  new Set(decode(s).toLowerCase().split(/[^a-z0-9]+/).filter((t) => t.length > 1));
const similarity = (a: string, b: string): number => {
  const A = tokens(a);
  const B = tokens(b);
  const inter = [...A].filter((t) => B.has(t)).length;
  return inter / (A.size + B.size - inter || 1);
};

const toMoney = (minor: string, unit: number): number => Number(minor) / 10 ** unit;

// ---------- fetch ----------

async function fetchPriced(count: number): Promise<WcProduct[]> {
  const out: WcProduct[] = [];
  for (let page = 1; out.length < count && page < 50; page++) {
    const res = await fetch(`${SOURCE}/wp-json/wc/store/products?per_page=50&page=${page}`, {
      headers: { 'User-Agent': 'Mozilla/5.0 (catalog import)' },
    });
    if (!res.ok) throw new Error(`Store API page ${page}: HTTP ${res.status}`);
    const batch = (await res.json()) as WcProduct[];
    if (batch.length === 0) break;
    for (const p of batch) {
      if (Number(p.prices.regular_price) > 0 && out.length < count) out.push(p);
      else if (Number(p.prices.regular_price) <= 0) console.log(`  skip (no price): ${decode(p.name)}`);
    }
  }
  return out;
}

async function downloadImage(src: string, baseName: string): Promise<{ url: string; filename: string; size: number; mimeType: string }> {
  const res = await fetch(src, { headers: { 'User-Agent': 'Mozilla/5.0 (catalog import)' } });
  if (!res.ok) throw new Error(`Image ${src}: HTTP ${res.status}`);
  const mimeType = (res.headers.get('content-type') ?? 'image/png').split(';')[0].trim();
  if (!mimeType.startsWith('image/')) throw new Error(`Image ${src}: not an image (${mimeType})`);
  const ext = { 'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif' }[mimeType] ?? (path.extname(new URL(src).pathname) || '.png');
  const buf = Buffer.from(await res.arrayBuffer());
  const filename = `${baseName}${ext}`;
  await fs.promises.writeFile(path.join(UPLOAD_DIR, filename), buf);
  return { url: `/uploads/product/${filename}`, filename, size: buf.length, mimeType };
}

// ---------- main ----------

async function main(): Promise<void> {
  console.log(`${APPLY ? 'APPLY' : 'DRY RUN'} — importing ${COUNT} products from ${SOURCE}\n`);
  const wc = await fetchPriced(COUNT);
  if (wc.length < COUNT) throw new Error(`Only found ${wc.length} priced products`);

  await connectDB();
  const admin = await User.findOne({ role: 'admin' }).select('_id');
  const oldProducts = await Product.find({}).select('_id productName isFeatured').lean();

  // Plan: which old product each new one replaces (for reference remapping + featured flag).
  const plan = wc.map((p) => {
    const name = decode(p.name).trim();
    let best: { id: Types.ObjectId; name: string; featured: boolean; score: number } | null = null;
    for (const o of oldProducts) {
      const score = similarity(name, o.productName);
      if (score >= 0.5 && (!best || score > best.score)) best = { id: o._id, name: o.productName, featured: o.isFeatured, score };
    }
    return { wc: p, name, match: best };
  });

  console.log('New products:');
  plan.forEach(({ wc: p, name, match }, i) => {
    const reg = toMoney(p.prices.regular_price, p.prices.currency_minor_unit);
    const sale = toMoney(p.prices.sale_price, p.prices.currency_minor_unit);
    console.log(
      `${String(i + 1).padStart(2)}. ${name} — ৳${reg}${sale > 0 && sale < reg ? ` (sale ৳${sale})` : ''}` +
        ` | ${p.categories.map((c) => decode(c.name)).join(', ')} | ${(p.brands ?? []).map((b) => b.name).join(', ') || '-'}` +
        ` | ${p.is_in_stock ? 'in stock' : 'OUT'} | imgs ${p.images.length}` +
        (match ? `\n      replaces: ${match.name}` : '')
    );
  });
  console.log(`\nOld products to hard-delete: ${oldProducts.length}`);

  if (!APPLY) {
    console.log('\nDry run only. Re-run with --apply to write.');
    await disconnectDB();
    return;
  }

  // 1. Categories & brands (match existing by slug or name, else create).
  const categoryId = new Map<number, Types.ObjectId>();
  const brandId = new Map<number, Types.ObjectId>();
  const allCats = await Category.find({}).select('_id slug name').lean();
  const allBrands = await Brand.find({}).select('_id slug name').lean();
  for (const p of wc) {
    for (const c of p.categories) {
      if (categoryId.has(c.id)) continue;
      const found = allCats.find((x) => x.slug === c.slug || norm(x.name) === norm(c.name));
      const doc = found ?? (await Category.create({ name: decode(c.name), slug: c.slug, isActive: true, parentCategory: null }));
      if (!found) { allCats.push(doc.toObject()); console.log(`+ category ${decode(c.name)}`); }
      categoryId.set(c.id, doc._id as Types.ObjectId);
    }
    for (const b of p.brands ?? []) {
      if (brandId.has(b.id)) continue;
      const found = allBrands.find((x) => x.slug === b.slug || norm(x.name) === norm(b.name));
      const doc = found ?? (await Brand.create({ name: decode(b.name), slug: b.slug, isActive: true }));
      if (!found) { allBrands.push(doc.toObject()); console.log(`+ brand ${decode(b.name)}`); }
      brandId.set(b.id, doc._id as Types.ObjectId);
    }
  }

  // 2. Images → uploads/product + MediaAsset (done before any delete, so a failed download aborts cleanly).
  await fs.promises.mkdir(UPLOAD_DIR, { recursive: true });
  const docs = [];
  for (const { wc: p, name, match } of plan) {
    const images = [];
    for (const [i, img] of p.images.slice(0, 10).entries()) {
      const saved = await downloadImage(img.src, `ocb-${p.id}-${i + 1}`);
      await MediaAsset.findOneAndUpdate(
        { path: `product/${saved.filename}` },
        { $set: { filename: saved.filename, url: saved.url, path: `product/${saved.filename}`, mimeType: saved.mimeType, size: saved.size, category: 'product', ...(admin ? { uploadedBy: admin._id } : {}) } },
        { upsert: true }
      );
      images.push({ url: saved.url, alt: decode(img.alt || name), order: i });
    }
    const unit = p.prices.currency_minor_unit;
    const regularPrice = toMoney(p.prices.regular_price, unit);
    const sale = toMoney(p.prices.sale_price, unit);
    const description = htmlToText(p.description) || name;
    const short = stripTags(p.short_description).trim();
    docs.push({
      productName: name,
      slug: p.slug,
      sku: p.sku?.trim() || `OCB-${p.id}`,
      description,
      shortDescription: (short || firstSentences(description)).slice(0, 500),
      regularPrice,
      ...(sale > 0 && sale < regularPrice ? { salePrice: sale } : {}),
      stockQuantity: p.is_in_stock ? DEFAULT_STOCK : 0,
      lowStockThreshold: 5,
      category: categoryId.get(p.categories[0].id),
      brand: p.brands?.[0] ? brandId.get(p.brands[0].id) : undefined,
      images,
      thumbnail: images[0]?.url,
      productType: 'simple',
      tags: (p.tags ?? []).map((t) => t.slug),
      features: listItems(p.description),
      specifications: { Source: `${SOURCE}/product/${p.slug}/` },
      isFeatured: match?.featured ?? false,
      isActive: true,
      isPublished: true,
      ...(admin ? { createdBy: admin._id, updatedBy: admin._id } : {}),
    });
    console.log(`✓ images for ${name} (${images.length})`);
  }

  // 3. Hard-delete old products, insert new ones.
  const oldIds = oldProducts.map((o) => o._id);
  const del = await Product.deleteMany({ _id: { $in: oldIds } });
  console.log(`\n🗑  Deleted ${del.deletedCount} old products`);
  const inserted = await Product.insertMany(docs);
  console.log(`✅ Inserted ${inserted.length} new products`);

  // 4. Repoint references old → new.
  const remap = new Map<string, Types.ObjectId>();
  plan.forEach(({ match }, i) => { if (match) remap.set(match.id.toString(), inserted[i]._id); });
  const db = mongoose.connection.db!;
  const arrayRefs: [string, string][] = [
    ['looks', 'products'],
    ['blogposts', 'recommendedProducts'],
    ['coupons', 'applicableProducts'],
    ['offers', 'products'],
    ['flashsales', 'products'],
    ['combos', 'products'],
  ];
  for (const [coll, field] of arrayRefs) {
    const rows = await db.collection(coll).find({ [field]: { $in: oldIds } }).toArray();
    for (const r of rows) {
      const next: Types.ObjectId[] = [];
      for (const id of r[field] as Types.ObjectId[]) {
        const n = oldIds.some((o) => o.equals(id)) ? remap.get(id.toString()) : id;
        if (n && !next.some((x) => x.equals(n))) next.push(n);
      }
      await db.collection(coll).updateOne({ _id: r._id }, { $set: { [field]: next } });
    }
    if (rows.length) console.log(`↪  ${coll}.${field}: updated ${rows.length}`);
  }
  for (const coll of ['deals', 'offers', 'reviews', 'preorderproducts']) {
    const field = coll === 'offers' ? 'giftProduct' : 'product';
    const rows = await db.collection(coll).find({ [field]: { $in: oldIds } }).toArray();
    for (const r of rows) {
      const n = remap.get(String(r[field]));
      if (n) await db.collection(coll).updateOne({ _id: r._id }, { $set: { [field]: n } });
      else console.warn(`⚠️  ${coll} ${r._id} pointed at a deleted product with no replacement`);
    }
    if (rows.length) console.log(`↪  ${coll}.${field}: checked ${rows.length}`);
  }

  await disconnectDB();
}

main().catch(async (err) => {
  console.error('❌ Import failed:', err);
  await disconnectDB().catch(() => undefined);
  process.exit(1);
});
