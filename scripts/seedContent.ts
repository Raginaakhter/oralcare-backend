/**
 * Seeds the storefront CMS with the content the frontend used to hard-code:
 * hero + promo banners, Deal of the Day, Shop the Look, blog posts,
 * testimonials, the Instagram grid and the footer link columns.
 *
 * Run AFTER seed:catalog (deals, looks and blog posts reference products).
 * Idempotent: every record is upserted by a natural key (title / slug / image),
 * so re-running updates instead of duplicating. Nothing is deleted.
 *
 * Banner images must be absolute URLs (the banner API validates that), so they
 * use the storefront origin serving /public/images (default: the live site).
 * Override with SEED_IMAGE_BASE=<origin> npm run seed:content
 */
import { Types } from 'mongoose';
import { connectDB, disconnectDB } from '../src/config/db';
import { Banner } from '../src/models/banner.model';
import { Product } from '../src/models/product.model';
import { Deal, Look, BlogPost, Testimonial, InstagramPost } from '../src/models/content.models';
import { FooterSection } from '../src/models/footerSection.model';
import { FooterSettings } from '../src/models/footerSettings.model';
import blogPosts from './seed-data/blogPosts.json';

const IMAGE_BASE = (process.env.SEED_IMAGE_BASE?.trim() || 'https://oralcarebd.com').replace(/\/+$/, '');
const abs = (path: string) => `${IMAGE_BASE}${path}`;
const DAY = 86_400_000;

// ---------------------------------------------------------------- Banners
const HERO = [
  {
    title: 'Your Smile Is Our Priority',
    subtitle: 'Signature Smiles',
    description: 'From gentle whitening to sensitivity relief — professional-grade oral care that lets your smile speak first.',
    image: '/images/hero/hero-1.jpg',
    buttonText: 'Shop Whitening',
    buttonLink: '/shop?category=teeth-whitening',
    secondaryButtonText: 'See Bestsellers',
    secondaryButtonLink: '/shop',
  },
  {
    title: 'Clinic-Grade Care, At Home',
    subtitle: 'Clinic-Grade Quality',
    description: 'Formulas trusted by dental clinics across Australia — now part of your daily routine in Bangladesh.',
    image: '/images/hero/hero-2.jpg',
    buttonText: 'Shop Clinic Picks',
    buttonLink: '/shop',
    secondaryButtonText: 'Browse Categories',
    secondaryButtonLink: '/categories',
  },
  {
    title: 'Clean Rituals, Fresh Results',
    subtitle: 'Clean Every Day',
    description: 'Build a routine you look forward to — brushes, pastes and rinses picked for everyday enamel-safe freshness.',
    image: '/images/hero/hero-3.jpg',
    buttonText: 'Shop Daily Care',
    buttonLink: '/shop?category=toothpaste',
    secondaryButtonText: 'Browse Brushes',
    secondaryButtonLink: '/shop?category=toothbrushes',
  },
  {
    title: 'Dentist-Approved Care, Delivered to Your Door',
    subtitle: 'Trusted by Dental Experts',
    description:
      'Every product on our shelves is recommended by dental professionals — authentic, enamel-safe and sourced directly from Australia.',
    image: '/images/hero/hero-4.jpg',
    buttonText: 'Shop Genuine Products',
    buttonLink: '/shop',
    secondaryButtonText: 'Meet the Experts',
    secondaryButtonLink: '/about-us',
  },
];

const PROMOS = [
  { title: 'Purple Power Whitening', subtitle: 'Whitening', image: '/images/products/p03.png', buttonText: 'Shop Whitening', buttonLink: '/shop?category=teeth-whitening' },
  { title: 'Confidence, All Day Long', subtitle: 'Fresh Breath', image: '/images/products/p11.png', buttonText: 'Shop Mouthwash', buttonLink: '/shop?category=floss-mouthwash' },
  { title: 'Save More on Top Brands', subtitle: 'Exclusive Offers', image: '/images/products/p09.png', buttonText: 'Explore Offers', buttonLink: '/shop?category=specials' },
];

// ---------------------------------------------------------------- Looks
const LOOKS = [
  {
    title: 'The Whitening Starter Edit',
    tag: "Editor's Pick",
    description: 'Three items. Fourteen days. A visibly brighter smile.',
    layout: 'feature' as const,
    image: '/images/products/p04.png',
    link: '/shop?category=teeth-whitening',
    products: ['white-glo-whitening-kit', 'white-glo-pro-white-205g', 'white-glo-pro-white-115g'],
  },
  { title: 'Daily Brush + Rinse', tag: 'Morning', description: 'Start the day fresh.', layout: 'tile' as const, image: '/images/products/p13.png', link: '/shop?category=toothpaste', products: ['sensodyne-deep-clean', 'therabreath-icy-mint'] },
  { title: 'Deep Sensitivity Care', tag: 'Night', description: 'Protect while you sleep.', layout: 'tile' as const, image: '/images/products/p14.png', link: '/shop?category=toothpaste', products: ['sensodyne-daily-care', 'white-glo-sleep-grind-guard'] },
  { title: 'Cool Mint Spray', tag: 'On the Go', description: 'Instant fresh breath.', layout: 'tile' as const, image: '/images/products/p10.png', link: '/product/ultrafresh-mint-spray', products: ['ultrafresh-mint-spray'] },
  { title: 'Charcoal Deep Clean', tag: 'Pro Level', description: 'Lift stubborn stains.', layout: 'tile' as const, image: '/images/products/p08.png', link: '/product/white-glo-charcoal', products: ['white-glo-charcoal'] },
];

// ---------------------------------------------------------------- Testimonials
const TESTIMONIALS = [
  {
    type: 'expert' as const,
    name: 'Dr. Farhana Islam',
    role: 'BDS · Oral Health Specialist',
    quote: 'Oral health is the foundation of overall well-being. Choose the right care, for a lifetime of healthy smiles.',
    image: '/images/doctor.png',
    rating: 5,
    isVerified: true,
  },
  {
    type: 'customer' as const,
    name: 'Afsana Rahman',
    role: 'Customer, Dhaka',
    quote: 'Best quality products and super fast delivery! OralCareBD is my trusted online store for all oral care needs.',
    image: '/images/customer.png',
    rating: 5,
    isVerified: false,
  },
];

const INSTAGRAM = ['p01', 'p03', 'p11', 'p08', 'p12', 'p09'].map((p) => `/images/products/${p}.png`);

const FOOTER_SECTIONS = [
  {
    title: 'Shop',
    links: [
      ['All Products', '/shop'],
      ['Toothpaste', '/shop?category=toothpaste'],
      ['Teeth Whitening', '/shop?category=teeth-whitening'],
      ['Floss & Mouthwash', '/shop?category=floss-mouthwash'],
      ['Toothbrushes & Guards', '/shop?category=toothbrushes'],
      ['Specials & Offers', '/shop?category=specials'],
    ],
  },
  {
    title: 'Information',
    links: [
      ['About Us', '/about-us'],
      ['Contact Us', '/contact-us'],
      ['Blog', '/blog'],
      ['Return & Refund Policy', '/return-refund-policy'],
      ['Privacy Policy', '/privacy-policy'],
      ['FAQ', '/faq'],
    ],
  },
  {
    title: 'Customer Service',
    links: [
      ['My Account', '/my-account'],
      ['Track Order', '/track-order'],
      ['Wishlist', '/wishlist'],
      ['Cart', '/cart'],
    ],
  },
];

/** The old hard-coded article picks mostly named products that don't exist; map to real ones. */
const PRODUCT_ALIASES: Record<string, string> = {
  'sensodyne-rapid-relief': 'sensodyne-deep-clean',
  'sensodyne-pronamel-daily-protection': 'sensodyne-daily-care',
  'white-glo-pure-white-kit': 'white-glo-whitening-kit',
  'white-glo-deep-stain-remover': 'white-glo-charcoal',
  'white-glo-activated-charcoal': 'white-glo-charcoal',
  'white-glo-coffee-tea-stain-paste': 'white-glo-pro-choice-150g',
  'therabreath-fresh-breath-oral-rinse': 'therabreath-fresh-breath',
  'therabreath-periodontist-rinse': 'therabreath-icy-mint',
};

async function main(): Promise<void> {
  await connectDB();

  const products = await Product.find({ isDeleted: false }).select('_id slug');
  const idBySlug = new Map(products.map((p) => [p.slug, p._id as Types.ObjectId]));
  const ids = (slugs: string[]) =>
    [...new Set(slugs.map((s) => idBySlug.get(PRODUCT_ALIASES[s] ?? s)).filter(Boolean).map(String))].map((s) => new Types.ObjectId(s));
  if (!products.length) console.warn('⚠️  No products found — run `npm run seed:catalog` first for deals/looks/blog links.');

  // Banners (hero + promo)
  const banners = [
    ...HERO.map((b, i) => ({ ...b, placement: 'hero' as const, displayOrder: i, textAlignment: 'left' as const })),
    ...PROMOS.map((b, i) => ({ ...b, placement: 'promo' as const, displayOrder: i, textAlignment: 'left' as const })),
  ];
  for (const { image, ...b } of banners) {
    await Banner.findOneAndUpdate(
      { title: b.title, placement: b.placement },
      {
        $set: { ...b, desktopImage: abs(image), imageAlt: b.title, isActive: true, isPublished: true },
        $setOnInsert: { overlayOpacity: 0, startDate: null, endDate: null },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Banners: ${HERO.length} hero, ${PROMOS.length} promo`);

  // Deal of the Day — only (re)set dates when the deal is new or has already ended.
  const dealProduct = idBySlug.get('white-glo-whitening-kit');
  if (dealProduct) {
    const title = 'Advanced Whitening Kit';
    const existing = await Deal.findOne({ title });
    const expired = !existing || existing.endsAt.getTime() < Date.now();
    await Deal.findOneAndUpdate(
      { title },
      {
        $set: {
          product: dealProduct,
          description: 'Remove deep-set stains and achieve a brighter smile with the professional-grade whitening kit.',
          badgeText: 'Up to 25% Off Today',
          displayOrder: 0,
          isActive: true,
          ...(expired ? { startsAt: new Date(), endsAt: new Date(Date.now() + 7 * DAY) } : {}),
        },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
    console.log(`✅ Deal of the Day${expired ? ' (runs 7 days from now)' : ' (dates kept)'}`);
  }

  for (const [i, l] of LOOKS.entries()) {
    await Look.findOneAndUpdate(
      { title: l.title },
      { $set: { ...l, products: ids(l.products), displayOrder: i, isActive: true } },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Looks: ${LOOKS.length}`);

  for (const p of blogPosts) {
    const { image, recommendedProductSlugs, publishedAt, ...rest } = p;
    await BlogPost.findOneAndUpdate(
      { slug: p.slug },
      {
        $set: {
          ...rest,
          coverImage: image,
          recommendedProducts: ids(recommendedProductSlugs),
          isPublished: true,
        },
        $setOnInsert: { publishedAt: new Date(publishedAt) },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Blog posts: ${blogPosts.length}`);

  for (const [i, t] of TESTIMONIALS.entries()) {
    await Testimonial.findOneAndUpdate(
      { name: t.name, type: t.type },
      { $set: { ...t, displayOrder: i, isActive: true } },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Testimonials: ${TESTIMONIALS.length}`);

  for (const [i, image] of INSTAGRAM.entries()) {
    await InstagramPost.findOneAndUpdate(
      { image },
      { $set: { image, displayOrder: i, isActive: true } },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }
  console.log(`✅ Instagram posts: ${INSTAGRAM.length}`);

  for (const [i, s] of FOOTER_SECTIONS.entries()) {
    await FooterSection.findOneAndUpdate(
      { title: s.title },
      {
        $set: {
          title: s.title,
          displayOrder: i,
          isActive: true,
          links: s.links.map(([title, url], j) => ({ title, url, target: '_self', displayOrder: j, isActive: true })),
        },
      },
      { upsert: true, setDefaultsOnInsert: true }
    );
  }
  // Footer settings: only fill a fresh document; never overwrite what an admin set.
  if (!(await FooterSettings.exists({}))) {
    await FooterSettings.create({
      description:
        'Oral Care BD brings the best of Australian oral care products to your doorstep with quality and convenience.',
      contactPhone: '+61 451 807 841',
      whatsappNumber: '61451807841',
      contactEmail: 'smile@oralcarebd.com',
      businessAddress: 'Sydney, NSW 2000, Australia',
      copyrightText: '© 2026 All Rights Reserved By Oral Care BD',
      newsletterEnabled: true,
      isActive: true,
    });
    console.log('✅ Footer settings created');
  }
  console.log(`✅ Footer sections: ${FOOTER_SECTIONS.length} (images from ${IMAGE_BASE})`);

  await disconnectDB();
}

main().catch((err) => {
  console.error('❌ Content seed failed:', err);
  process.exit(1);
});
