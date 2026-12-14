/**
 * Seeds the starter catalog: 5 categories, 5 brands, 16 products.
 *
 * Idempotent — categories/brands are upserted by slug and products by SKU,
 * so re-running updates the existing records instead of duplicating them.
 * Stock is only set when a product is first created (later runs keep live stock).
 *
 * Images point at files in the frontend's public/ folder. The API validators
 * require absolute URLs, so they use the storefront origin (default: the live site).
 * Override with SEED_IMAGE_BASE=<origin> npm run seed:catalog
 */
import { connectDB, disconnectDB } from '../src/config/db';
import { Category } from '../src/models/category.model';
import { Brand } from '../src/models/brand.model';
import { Product } from '../src/models/product.model';
import { User } from '../src/models/user.model';

const IMAGE_BASE = (process.env.SEED_IMAGE_BASE?.trim() || 'https://oralcarebd.com').replace(/\/+$/, '');
const img = (file: string) => `${IMAGE_BASE}/images/products/${file}`;

const CATEGORIES = [
  {
    slug: 'toothpaste',
    name: 'Toothpaste',
    description: 'Daily sensitivity care, whitening and gum-health pastes from trusted brands.',
    image: `${IMAGE_BASE}/images/cat-toothpaste.png`,
  },
  {
    slug: 'teeth-whitening',
    name: 'Teeth Whitening',
    description: 'Professional whitening kits, purple pastes and charcoal formulas for a brighter smile.',
    image: `${IMAGE_BASE}/images/cat-whitening.png`,
  },
  {
    slug: 'floss-mouthwash',
    name: 'Floss & Mouthwash',
    description: 'Dentist-formulated rinses, sprays and flosses for all-day freshness.',
    image: `${IMAGE_BASE}/images/cat-mouthwash.png`,
  },
  {
    slug: 'toothbrushes',
    name: 'Toothbrushes & Guards',
    description: 'Manual brushes, electric brushes and night guards for every smile.',
    image: `${IMAGE_BASE}/images/cat-toothbrush.png`,
  },
  {
    slug: 'specials',
    name: 'Specials & Offers',
    description: 'Value packs, denture care and limited-time deals.',
    image: `${IMAGE_BASE}/images/cat-kids.png`,
  },
];

const BRANDS = [
  { slug: 'white-glo', name: 'White Glo', description: 'Australian whitening specialists.' },
  { slug: 'sensodyne', name: 'Sensodyne', description: 'Sensitivity relief recommended by dentists.' },
  { slug: 'therabreath', name: 'TheraBreath', description: 'Dentist-formulated fresh-breath care.' },
  { slug: 'steradent', name: 'Steradent', description: 'Denture cleaning and care.' },
  { slug: 'ultrafresh', name: 'Ultrafresh', description: 'On-the-go breath fresheners.' },
];

interface SeedProduct {
  slug: string;
  sku: string;
  productName: string;
  category: string;
  brand: string;
  regularPrice: number;
  salePrice?: number;
  stockQuantity: number;
  image: string;
  shortDescription: string;
  description: string;
  isFeatured?: boolean;
  tags: string[];
  features: string[];
  specifications: Record<string, string>;
}

const PRODUCTS: SeedProduct[] = [
  {
    slug: 'white-glo-whitening-kit',
    sku: 'WG-KIT-ADV',
    productName: 'White Glo Teeth Whitening Kit Advanced',
    category: 'teeth-whitening',
    brand: 'white-glo',
    regularPrice: 5499,
    salePrice: 4899,
    stockQuantity: 24,
    image: 'p01.png',
    shortDescription: 'Professional-grade whitening kit with red + blue light spectrum.',
    description:
      'Professional-grade teeth whitening kit with red + blue light spectrum. Removes up to 10 years of yellow stains, enamel-safe, no sensitivity.',
    isFeatured: true,
    tags: ['whitening', 'led', 'kit'],
    features: ['Red + blue LED light', 'Enamel-safe formula', 'Visible results in 7 days'],
    specifications: { Origin: 'Australia', 'Treatment length': '7 days' },
  },
  {
    slug: 'white-glo-sleep-grind-guard',
    sku: 'WG-GUARD-01',
    productName: 'White Glo Sleep Grind Guard',
    category: 'toothbrushes',
    brand: 'white-glo',
    regularPrice: 1649,
    stockQuantity: 18,
    image: 'p02.png',
    shortDescription: 'Mouldable night guard against teeth grinding.',
    description: 'Mouldable night guard that protects teeth from grinding (bruxism) during sleep.',
    tags: ['night-guard', 'bruxism'],
    features: ['Boil-and-bite custom fit', 'Includes storage case'],
    specifications: { Origin: 'Australia', Material: 'BPA-free EVA' },
  },
  {
    slug: 'white-glo-purple-toothpaste',
    sku: 'WG-PURPLE-205',
    productName: 'White Glo Purple Toothpaste 205g',
    category: 'toothpaste',
    brand: 'white-glo',
    regularPrice: 1149,
    stockQuantity: 60,
    image: 'p03.png',
    shortDescription: 'Purple colour corrector for an instantly brighter smile.',
    description: 'Purple colour corrector that neutralises yellow tones for an instantly brighter smile.',
    tags: ['whitening', 'colour-corrector'],
    features: ['Instant colour correction', 'Fluoride protection'],
    specifications: { Origin: 'Australia', Size: '205g' },
  },
  {
    slug: 'white-glo-pro-white-205g',
    sku: 'WG-PROWHITE-205',
    productName: 'White Glo Professional White Whitening Toothpaste 205g',
    category: 'toothpaste',
    brand: 'white-glo',
    regularPrice: 1149,
    stockQuantity: 45,
    image: 'p04.png',
    shortDescription: 'Family-size professional whitening paste.',
    description: 'Family-size professional whitening paste with mild abrasives to remove surface stains.',
    tags: ['whitening', 'family-size'],
    features: ['Removes surface stains', 'Fresh mint flavour'],
    specifications: { Origin: 'Australia', Size: '205g' },
  },
  {
    slug: 'white-glo-pro-white-115g',
    sku: 'WG-PROWHITE-115',
    productName: 'White Glo Professional White Whitening Toothpaste 115g',
    category: 'toothpaste',
    brand: 'white-glo',
    regularPrice: 749,
    stockQuantity: 80,
    image: 'p05.png',
    shortDescription: 'Everyday whitening toothpaste, travel size.',
    description: 'Everyday whitening toothpaste in a travel-friendly 115g size.',
    tags: ['whitening', 'travel'],
    features: ['Travel-friendly tube', 'Daily whitening'],
    specifications: { Origin: 'Australia', Size: '115g' },
  },
  {
    slug: 'white-glo-pro-choice-150g',
    sku: 'WG-PROCHOICE-150',
    productName: 'White Glo Professional Choice Whitening 150g',
    category: 'toothpaste',
    brand: 'white-glo',
    regularPrice: 899,
    stockQuantity: 4,
    image: 'p06.png',
    shortDescription: 'Extra-strength whitening for coffee and tea drinkers.',
    description: 'Extra-strength whitening formula recommended for coffee, tea and red-wine drinkers.',
    tags: ['whitening', 'extra-strength'],
    features: ['Extra-strength formula', 'Fights coffee & tea stains'],
    specifications: { Origin: 'Australia', Size: '150g' },
  },
  {
    slug: 'steradent-cleaning-tablets',
    sku: 'ST-TABS-30',
    productName: 'Steradent Denture Cleaning Tablets 30 pack',
    category: 'specials',
    brand: 'steradent',
    regularPrice: 699,
    stockQuantity: 35,
    image: 'p07.png',
    shortDescription: 'Kills 99.9% of bacteria on dentures.',
    description: 'Extra-strength intensive whitening tablets that kill 99.9% of bacteria on dentures.',
    tags: ['denture-care'],
    features: ['Kills 99.9% of bacteria', 'Removes tough stains'],
    specifications: { Origin: 'Australia', 'Pack size': '30 tablets' },
  },
  {
    slug: 'white-glo-charcoal',
    sku: 'WG-CHARCOAL-205',
    productName: 'White Glo Charcoal Deep Stain Remover 205g',
    category: 'toothpaste',
    brand: 'white-glo',
    regularPrice: 1199,
    salePrice: 1049,
    stockQuantity: 50,
    image: 'p08.png',
    shortDescription: 'Activated charcoal for deep stains.',
    description: 'Activated charcoal formula that lifts deep stains without harming enamel.',
    tags: ['whitening', 'charcoal'],
    features: ['Activated charcoal', 'Enamel-safe'],
    specifications: { Origin: 'Australia', Size: '205g' },
  },
  {
    slug: 'white-glo-accelerator-kit',
    sku: 'WG-ACCEL-KIT',
    productName: 'White Glo Accelerator Kit',
    category: 'teeth-whitening',
    brand: 'white-glo',
    regularPrice: 3499,
    salePrice: 2999,
    stockQuantity: 15,
    image: 'p09.png',
    shortDescription: 'Serum + LED accelerator for salon-level results.',
    description: 'Serum + LED accelerator for salon-level whitening results at home.',
    isFeatured: true,
    tags: ['whitening', 'led', 'kit'],
    features: ['Whitening serum included', 'LED accelerator'],
    specifications: { Origin: 'Australia' },
  },
  {
    slug: 'ultrafresh-mint-spray',
    sku: 'UF-SPRAY-12',
    productName: 'Ultrafresh Breath Fresheners Cool Mint Spray 12mL',
    category: 'floss-mouthwash',
    brand: 'ultrafresh',
    regularPrice: 699,
    stockQuantity: 0,
    image: 'p10.png',
    shortDescription: 'Pocket-size cool mint spray.',
    description: 'Pocket-size cool mint spray for instant fresh breath, anywhere, anytime.',
    tags: ['fresh-breath', 'spray'],
    features: ['Pocket size', 'Instant freshness'],
    specifications: { Origin: 'Australia', Volume: '12mL' },
  },
  {
    slug: 'therabreath-icy-mint',
    sku: 'TB-ICY-473',
    productName: 'TheraBreath Mouthwash Invigorating Icy Mint 473mL',
    category: 'floss-mouthwash',
    brand: 'therabreath',
    regularPrice: 2399,
    stockQuantity: 30,
    image: 'p11.png',
    shortDescription: 'Alcohol-free mouthwash for 24-hour fresh breath.',
    description: 'Dentist-formulated alcohol-free mouthwash with oxygenating technology for 24-hour fresh breath.',
    tags: ['mouthwash', 'alcohol-free'],
    features: ['Alcohol-free', '24-hour fresh breath'],
    specifications: { Origin: 'USA', Volume: '473mL' },
  },
  {
    slug: 'therabreath-fresh-breath',
    sku: 'TB-MILD-473',
    productName: 'TheraBreath Fresh Breath Oral Rinse Mild Mint 473mL',
    category: 'floss-mouthwash',
    brand: 'therabreath',
    regularPrice: 2249,
    salePrice: 1999,
    stockQuantity: 28,
    image: 'p12.png',
    shortDescription: 'Mild mint rinse, gentle on sensitive mouths.',
    description: 'Mild mint formula gentle enough for sensitive mouths, strong enough to eliminate bad breath.',
    isFeatured: true,
    tags: ['mouthwash', 'sensitive'],
    features: ['Gentle mild mint', 'Alcohol-free'],
    specifications: { Origin: 'USA', Volume: '473mL' },
  },
  {
    slug: 'sensodyne-deep-clean',
    sku: 'SD-DEEP-100',
    productName: 'Sensodyne Deep Clean Toothpaste 100g',
    category: 'toothpaste',
    brand: 'sensodyne',
    regularPrice: 1099,
    stockQuantity: 55,
    image: 'p13.png',
    shortDescription: 'Sensitivity relief with a deep-clean formula.',
    description: 'Daily sensitivity relief combined with a deep-clean formula for healthy gums.',
    tags: ['sensitive', 'gum-care'],
    features: ['Sensitivity relief', 'Deep clean'],
    specifications: { Origin: 'Australia', Size: '100g' },
  },
  {
    slug: 'sensodyne-daily-care',
    sku: 'SD-DAILY-100',
    productName: 'Sensodyne Daily Care Fluoride Toothpaste 100g',
    category: 'toothpaste',
    brand: 'sensodyne',
    regularPrice: 1099,
    stockQuantity: 70,
    image: 'p14.png',
    shortDescription: 'Everyday fluoride protection for sensitive teeth.',
    description: 'Everyday fluoride protection designed for sensitive teeth. 100g family tube.',
    tags: ['sensitive', 'fluoride'],
    features: ['Fluoride protection', 'For sensitive teeth'],
    specifications: { Origin: 'Australia', Size: '100g' },
  },
  {
    slug: 'sensodyne-daily-whitening-2pack',
    sku: 'SD-WHITE-2PK',
    productName: 'Sensodyne Daily Care + Whitening Toothpaste 100g x 2 pack',
    category: 'specials',
    brand: 'sensodyne',
    regularPrice: 1999,
    salePrice: 1799,
    stockQuantity: 20,
    image: 'p15.png',
    shortDescription: 'Value twin-pack of whitening + sensitivity care.',
    description: 'Twin-pack of daily whitening + sensitivity care for the whole family.',
    tags: ['value-pack', 'sensitive', 'whitening'],
    features: ['2 × 100g tubes', 'Whitening + sensitivity care'],
    specifications: { Origin: 'Australia', 'Pack size': '2 × 100g' },
  },
  {
    slug: 'sensodyne-daily-whitening-50g',
    sku: 'SD-WHITE-50',
    productName: 'Sensodyne Daily Care & Whitening Toothpaste 50g',
    category: 'toothpaste',
    brand: 'sensodyne',
    regularPrice: 649,
    stockQuantity: 3,
    image: 'p16.png',
    shortDescription: 'Travel-size whitening sensitivity paste.',
    description: 'Travel-size whitening sensitivity paste — perfect for on-the-go smiles.',
    tags: ['sensitive', 'whitening', 'travel'],
    features: ['Travel size', 'Whitening + sensitivity'],
    specifications: { Origin: 'Australia', Size: '50g' },
  },
];

async function main(): Promise<void> {
  await connectDB();
  const admin = await User.findOne({ role: 'admin' }).select('_id');

  const categoryIds = new Map<string, unknown>();
  for (const c of CATEGORIES) {
    const doc = await Category.findOneAndUpdate(
      { slug: c.slug },
      { $set: { ...c, isActive: true }, $setOnInsert: { parentCategory: null } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    categoryIds.set(c.slug, doc._id);
  }
  console.log(`✅ Categories: ${CATEGORIES.length}`);

  const brandIds = new Map<string, unknown>();
  for (const b of BRANDS) {
    const doc = await Brand.findOneAndUpdate(
      { slug: b.slug },
      { $set: { ...b, isActive: true } },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true }
    );
    brandIds.set(b.slug, doc._id);
  }
  console.log(`✅ Brands: ${BRANDS.length}`);

  let created = 0;
  let updated = 0;
  for (const p of PRODUCTS) {
    const { image, stockQuantity, category, brand, salePrice, ...fields } = p;
    const url = img(image);
    const existing = await Product.exists({ sku: p.sku });
    await Product.findOneAndUpdate(
      { sku: p.sku },
      {
        $set: {
          ...fields,
          category: categoryIds.get(category),
          brand: brandIds.get(brand),
          images: [{ url, alt: p.productName, order: 0 }],
          thumbnail: url,
          productType: 'simple',
          lowStockThreshold: 5,
          isFeatured: p.isFeatured ?? false,
          isActive: true,
          isPublished: true,
          isDeleted: false,
          deletedAt: null,
          ...(admin ? { updatedBy: admin._id } : {}),
        },
        ...(salePrice === undefined ? { $unset: { salePrice: 1 } } : {}),
        $setOnInsert: { stockQuantity, ...(admin ? { createdBy: admin._id } : {}) },
      },
      { upsert: true, returnDocument: 'after', setDefaultsOnInsert: true, runValidators: false }
    );
    if (salePrice !== undefined) await Product.updateOne({ sku: p.sku }, { $set: { salePrice } });
    if (existing) updated++;
    else created++;
  }
  console.log(`✅ Products: ${created} created, ${updated} updated (images from ${IMAGE_BASE})`);

  await disconnectDB();
}

main().catch((err) => {
  console.error('❌ Catalog seed failed:', err);
  process.exit(1);
});
