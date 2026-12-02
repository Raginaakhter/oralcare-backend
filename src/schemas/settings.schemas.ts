import { z } from 'zod';
import { SHIPPING_METHOD_CODES } from '../config/order.config';
import { imageRef } from './shared.schemas';

const str = (max: number) => z.string().trim().max(max);
const optStr = (max: number) => str(max).optional();
/** Empty string clears the value. */
const optEmail = z.union([z.literal(''), z.string().trim().toLowerCase().email().max(254)]).optional();
const optUrl = z.union([z.literal(''), z.string().trim().url().max(2048)]).optional();
const optImage = z.union([z.literal(''), imageRef]).optional();
const hexColor = z.string().trim().regex(/^#[0-9a-f]{6}$/i, 'Must be a #rrggbb colour').optional();
const money = z.number().min(0).max(10_000_000);
const bool = z.boolean().optional();

// ---------------------------------------------------------------------------
// Store settings (PUT /admin/settings/:section). Every field is optional; a
// PUT merges into what is saved. Secret fields left out, or sent back still
// masked ("••••••••…"), keep their saved value; "" clears them.
// ---------------------------------------------------------------------------

export const PAYMENT_GATEWAYS = ['bkash', 'nagad', 'rocket', 'sslcommerz'] as const;

const gatewaySchema = z
  .object({
    enabled: bool,
    sandbox: bool,
    /** e.g. bKash { appKey, appSecret, username, password }, SSLCommerz { storeId, storePassword }. */
    credentials: z.record(z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{0,40}$/), str(4000)).optional(),
  })
  .strict();

export const settingsSectionSchemas = {
  general: z
    .object({
      storeName: optStr(120),
      legalName: optStr(200),
      supportEmail: optEmail,
      supportPhone: optStr(40),
      tradeLicenseNo: optStr(80),
      binNumber: optStr(80),
      address: optStr(500),
      logo: optImage,
      favicon: optImage,
      primaryColor: hexColor,
      accentColor: hexColor,
      currency: z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/).optional(),
      timezone: optStr(60),
      language: z.enum(['en', 'bn']).optional(),
    })
    .strict(),

  payments: z
    .object({
      gateways: z.object(Object.fromEntries(PAYMENT_GATEWAYS.map((g) => [g, gatewaySchema.optional()]))).strict().optional(),
      cod: z
        .object({
          enabled: bool,
          /** null = no limit. */
          maxOrderValue: money.nullable().optional(),
          /** Flat extra charge added to COD orders. */
          extraCharge: money.optional(),
        })
        .strict()
        .optional(),
    })
    .strict(),

  checkout: z
    .object({
      minOrderAmount: money.optional(),
      orderNumberPrefix: z.string().trim().toUpperCase().regex(/^[A-Z0-9]{1,8}$/).optional(),
      autoCancelUnpaidHours: z.number().min(0).max(720).optional(),
      returnWindowDays: z.number().int().min(0).max(365).optional(),
      allowGuestCheckout: bool,
      requirePhoneOtpForCod: bool,
      allowCancellationRequests: bool,
      vat: z
        .object({
          enabled: bool,
          rate: z.number().min(0).max(100).optional(),
          pricesIncludeVat: bool,
        })
        .strict()
        .optional(),
    })
    .strict(),

  notifications: z
    .object({
      email: z
        .object({
          fromName: optStr(120),
          fromEmail: optEmail,
          smtpHost: optStr(200),
          smtpPort: z.number().int().min(1).max(65535).nullable().optional(),
          smtpUser: optStr(200),
          smtpPassword: optStr(500),
        })
        .strict()
        .optional(),
      sms: z
        .object({
          provider: z.enum(['', 'ssl_wireless', 'bulksmsbd', 'alpha_sms']).optional(),
          senderId: optStr(40),
          apiKey: optStr(500),
        })
        .strict()
        .optional(),
      /** Which customer events send a message, e.g. { order_confirmed: true, order_shipped: false }. */
      customerEvents: z.record(z.string().regex(/^[a-z_]{2,40}$/), z.boolean()).optional(),
      staff: z
        .object({
          newOrderAlertEmail: optEmail,
          lowStockAlerts: bool,
          dailySummary: bool,
        })
        .strict()
        .optional(),
    })
    .strict(),

  seo: z
    .object({
      homeTitle: optStr(160),
      metaDescription: optStr(320),
      keywords: optStr(500),
      shareImage: optImage,
      allowIndexing: bool,
      autoSitemap: bool,
      social: z
        .object({ facebook: optUrl, instagram: optUrl, youtube: optUrl, tiktok: optUrl })
        .strict()
        .optional(),
    })
    .strict(),

  integrations: z
    .object({
      ga4Id: optStr(40),
      gtmId: optStr(40),
      facebookPixelId: optStr(40),
      facebookCapiToken: optStr(1000),
      messengerPageId: optStr(60),
      whatsappNumber: optStr(30),
      cloudinaryOptimisation: bool,
    })
    .strict(),

  maintenance: z
    .object({
      enabled: bool,
      message: optStr(1000),
    })
    .strict(),
} as const;

export type SettingsSection = keyof typeof settingsSectionSchemas;
export const SETTINGS_SECTIONS = Object.keys(settingsSectionSchemas) as SettingsSection[];

// ---------------------------------------------------------------------------
// Delivery charges (PUT /admin/shipping/settings)
// ---------------------------------------------------------------------------

const zoneSchema = z
  .object({
    code: z.enum(SHIPPING_METHOD_CODES),
    name: z.string().trim().min(2).max(80).optional(),
    description: optStr(300),
    /** Base charge (৳), covers up to `includedWeightKg`. */
    charge: money.optional(),
    /** Extra charge per kg above the included weight. */
    perKg: money.optional(),
    estimatedDays: z
      .object({ min: z.number().int().min(0).max(60), max: z.number().int().min(0).max(60) })
      .refine((d) => d.min <= d.max, { message: 'min must be ≤ max' })
      .optional(),
    codAvailable: bool,
    isActive: bool,
  })
  .strict();

export const shippingSettingsSchema = z
  .object({
    /** Zones to change, matched by code; zones left out keep their values. */
    zones: z.array(zoneSchema).max(SHIPPING_METHOD_CODES.length).optional(),
    /** Replaces the whole list. The charge replaces the zone's base charge for that district. */
    districtOverrides: z
      .array(z.object({ district: z.string().trim().min(2).max(80), charge: money }).strict())
      .max(100)
      .optional(),
    /** Order value (after discounts) for free delivery; 0 or null turns it off. */
    freeShippingThreshold: money.nullable().optional(),
    /** Weight covered by the base charge; above it, perKg applies. */
    includedWeightKg: z.number().min(0).max(1000).optional(),
    /** % of the order value added to cash-on-delivery orders. */
    codChargePercent: z.number().min(0).max(100).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' })
  .refine((v) => !v.zones || new Set(v.zones.map((z) => z.code)).size === v.zones.length, {
    message: 'Each zone code may appear only once',
    path: ['zones'],
  })
  .refine(
    (v) =>
      !v.districtOverrides ||
      new Set(v.districtOverrides.map((d) => d.district.toLowerCase())).size === v.districtOverrides.length,
    { message: 'Each district may appear only once', path: ['districtOverrides'] }
  );

export type ShippingSettingsInput = z.infer<typeof shippingSettingsSchema>;
