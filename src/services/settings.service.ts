import { Types } from 'mongoose';
import { Setting } from '../models/setting.model';
import { ENV } from '../config/env';
import { SHIPPING_METHODS } from '../config/order.config';
import { AppError } from '../utils/AppError';
import { TTLCache } from '../utils/cache';
import { encryptSecret, decryptSecret, maskSecret, isMasked, isEncrypted } from '../utils/secretBox';
import {
  settingsSectionSchemas,
  SettingsSection,
  SETTINGS_SECTIONS,
  PAYMENT_GATEWAYS,
  ShippingSettingsInput,
} from '../schemas/settings.schemas';

type Obj = Record<string, unknown>;

const isPlainObject = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v) && !(v instanceof Date) && !(v instanceof Types.ObjectId);

/** Objects merge key by key; arrays and scalars from `patch` replace. `undefined` is skipped. */
export const deepMerge = <T>(base: T, patch: unknown): T => {
  if (!isPlainObject(base) || !isPlainObject(patch)) return (patch === undefined ? base : patch) as T;
  const out: Obj = { ...base };
  for (const [k, v] of Object.entries(patch)) {
    if (v === undefined) continue;
    out[k] = isPlainObject(out[k]) && isPlainObject(v) ? deepMerge(out[k], v) : v;
  }
  return out as T;
};

const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v ?? null)) as T;

// ---------------------------------------------------------------------------
// Defaults
// ---------------------------------------------------------------------------

const DEFAULTS: Record<SettingsSection, Obj> = {
  general: {
    storeName: ENV.STORE_NAME,
    legalName: '',
    supportEmail: ENV.STORE_EMAIL,
    supportPhone: ENV.STORE_PHONE,
    tradeLicenseNo: '',
    binNumber: '',
    address: ENV.STORE_ADDRESS,
    logo: '',
    favicon: '',
    primaryColor: '#0d9488',
    accentColor: '#4f46e5',
    currency: ENV.CURRENCY,
    timezone: 'Asia/Dhaka',
    language: 'en',
  },
  payments: {
    gateways: Object.fromEntries(
      PAYMENT_GATEWAYS.map((g) => [g, { enabled: false, sandbox: true, credentials: {} }])
    ),
    cod: { enabled: true, maxOrderValue: null, extraCharge: 0 },
  },
  checkout: {
    minOrderAmount: 0,
    orderNumberPrefix: ENV.ORDER_NUMBER_PREFIX,
    autoCancelUnpaidHours: Math.round((ENV.ONLINE_PAYMENT_TIMEOUT_MIN / 60) * 100) / 100,
    returnWindowDays: ENV.RETURN_WINDOW_DAYS,
    allowGuestCheckout: false,
    requirePhoneOtpForCod: false,
    allowCancellationRequests: true,
    vat: { enabled: false, rate: 0, pricesIncludeVat: true },
  },
  notifications: {
    email: { fromName: ENV.STORE_NAME, fromEmail: '', smtpHost: '', smtpPort: null, smtpUser: '', smtpPassword: '' },
    sms: { provider: '', senderId: '', apiKey: '' },
    customerEvents: {
      order_placed: true,
      order_confirmed: true,
      order_shipped: true,
      order_out_for_delivery: true,
      order_delivered: true,
      order_cancelled: true,
      order_refunded: true,
    },
    staff: { newOrderAlertEmail: '', lowStockAlerts: true, dailySummary: false },
  },
  seo: {
    homeTitle: ENV.STORE_NAME,
    metaDescription: '',
    keywords: '',
    shareImage: '',
    allowIndexing: true,
    autoSitemap: true,
    social: { facebook: '', instagram: '', youtube: '', tiktok: '' },
  },
  integrations: {
    ga4Id: '',
    gtmId: '',
    facebookPixelId: '',
    facebookCapiToken: '',
    messengerPageId: '',
    whatsappNumber: '',
    cloudinaryOptimisation: false,
  },
  maintenance: { enabled: false, message: "We're making some improvements and will be right back." },
};

/** Paths of secret fields; "*" matches any key. */
const SECRET_PATHS: Partial<Record<SettingsSection, string[][]>> = {
  payments: [['gateways', '*', 'credentials', '*']],
  notifications: [
    ['email', 'smtpPassword'],
    ['sms', 'apiKey'],
  ],
  integrations: [['facebookCapiToken']],
};

/** Calls fn(parent, key, concretePath) for every existing node matching `path`. */
const visit = (
  obj: unknown,
  path: string[],
  fn: (parent: Obj, key: string, concrete: string[]) => void,
  trail: string[] = []
): void => {
  if (!isPlainObject(obj) || !path.length) return;
  const [head, ...rest] = path;
  const keys = head === '*' ? Object.keys(obj) : head in obj ? [head] : [];
  for (const k of keys) {
    if (rest.length) visit(obj[k], rest, fn, [...trail, k]);
    else fn(obj, k, [...trail, k]);
  }
};

const readAt = (obj: unknown, keys: string[]): unknown =>
  keys.reduce<unknown>((o, k) => (isPlainObject(o) ? o[k] : undefined), obj);

// ---------------------------------------------------------------------------
// Storage
// ---------------------------------------------------------------------------

const cache = new TTLCache<Obj>(30_000);

const loadRaw = (key: string): Promise<Obj> =>
  cache.wrap(key, async () => {
    const doc = await Setting.findOne({ key }).lean();
    return (doc?.value as Obj) ?? {};
  });

const saveRaw = async (key: string, value: Obj, actorId?: string): Promise<void> => {
  await Setting.updateOne(
    { key },
    { $set: { value, updatedBy: actorId ? new Types.ObjectId(actorId) : null } },
    { upsert: true }
  );
  cache.invalidate(key);
};

export const _clearSettingsCache = (): void => cache.invalidate();

const assertSection = (s: string): SettingsSection => {
  if (!SETTINGS_SECTIONS.includes(s as SettingsSection)) {
    throw new AppError(`Unknown settings section "${s}"`, 404, { allowed: SETTINGS_SECTIONS });
  }
  return s as SettingsSection;
};

/** Full section with defaults; secrets decrypted (server-side use only). */
export const getSectionInternal = async <T = Obj>(section: SettingsSection): Promise<T> => {
  const merged = deepMerge(clone(DEFAULTS[section]), clone(await loadRaw(section)));
  for (const p of SECRET_PATHS[section] ?? []) {
    visit(merged, p, (parent, k) => {
      if (typeof parent[k] === 'string') parent[k] = decryptSecret(parent[k] as string);
    });
  }
  return merged as T;
};

/** Section as the dashboard sees it: secrets masked. */
const getSectionMasked = async (section: SettingsSection): Promise<Obj> => {
  const merged = deepMerge(clone(DEFAULTS[section]), clone(await loadRaw(section)));
  for (const p of SECRET_PATHS[section] ?? []) {
    visit(merged, p, (parent, k) => {
      parent[k] = maskSecret(parent[k] as string);
    });
  }
  return merged;
};

export const getAllSettings = async (): Promise<Record<SettingsSection, Obj>> => {
  const entries = await Promise.all(SETTINGS_SECTIONS.map(async (s) => [s, await getSectionMasked(s)] as const));
  return Object.fromEntries(entries) as Record<SettingsSection, Obj>;
};

export const updateSettingsSection = async (
  sectionKey: string,
  body: unknown,
  actorId?: string
): Promise<Obj> => {
  const section = assertSection(sectionKey);
  const parsed = settingsSectionSchemas[section].safeParse(body ?? {});
  if (!parsed.success) {
    throw new AppError(
      'Validation failed',
      400,
      parsed.error.issues.map((i) => ({ field: i.path.join('.') || '(root)', message: i.message }))
    );
  }
  const incoming = clone(parsed.data) as Obj;
  const stored = clone(await loadRaw(section));

  for (const p of SECRET_PATHS[section] ?? []) {
    visit(incoming, p, (parent, k, path) => {
      const v = parent[k];
      if (isMasked(v)) {
        // Unchanged secret sent back from the form: keep what is saved.
        const prev = readAt(stored, path);
        if (prev === undefined) delete parent[k];
        else parent[k] = prev;
      } else if (typeof v === 'string' && v !== '' && !isEncrypted(v)) {
        parent[k] = encryptSecret(v);
      }
    });
  }

  const next = deepMerge(stored, incoming);
  await saveRaw(section, next, actorId);
  return getSectionMasked(section);
};

// ---------------------------------------------------------------------------
// Typed getters used by checkout, reports and the storefront
// ---------------------------------------------------------------------------

export interface CheckoutSettings {
  minOrderAmount: number;
  allowCancellationRequests: boolean;
  returnWindowDays: number;
  vat: { enabled: boolean; rate: number; pricesIncludeVat: boolean };
}
export const getCheckoutSettings = () => getSectionInternal<CheckoutSettings>('checkout');

export interface CodSettings {
  enabled: boolean;
  maxOrderValue: number | null;
  extraCharge: number;
}
export const getCodSettings = async (): Promise<CodSettings> =>
  (await getSectionInternal<{ cod: CodSettings }>('payments')).cod;

export const getCustomerEventSettings = async (): Promise<Record<string, boolean>> =>
  (await getSectionInternal<{ customerEvents: Record<string, boolean> }>('notifications')).customerEvents ?? {};

/** Non-secret settings the storefront needs (GET /settings/public). */
export const getPublicSettings = async (): Promise<Obj> => {
  const [general, seo, integrations, maintenance, checkout, payments, shipping] = await Promise.all([
    getSectionInternal('general'),
    getSectionInternal('seo'),
    getSectionInternal<Obj>('integrations'),
    getSectionInternal('maintenance'),
    getCheckoutSettings(),
    getSectionInternal<{ gateways: Record<string, { enabled: boolean }>; cod: CodSettings }>('payments'),
    getShippingSettings(),
  ]);
  const { facebookCapiToken: _secret, ...publicIntegrations } = integrations;
  return {
    general,
    seo,
    integrations: publicIntegrations,
    maintenance,
    checkout: {
      minOrderAmount: checkout.minOrderAmount,
      allowCancellationRequests: checkout.allowCancellationRequests,
      returnWindowDays: checkout.returnWindowDays,
      vat: checkout.vat,
    },
    payments: {
      cod: payments.cod,
      gateways: Object.fromEntries(Object.entries(payments.gateways).map(([k, g]) => [k, { enabled: !!g.enabled }])),
    },
    shipping: {
      freeShippingThreshold: shipping.freeShippingThreshold || null,
      codChargePercent: shipping.codChargePercent,
    },
  };
};

// ---------------------------------------------------------------------------
// Delivery charges
// ---------------------------------------------------------------------------

export interface ShippingZone {
  code: string;
  name: string;
  description: string;
  charge: number;
  perKg: number;
  estimatedDays: { min: number; max: number };
  codAvailable: boolean;
  isActive: boolean;
}

export interface ShippingSettings {
  zones: ShippingZone[];
  districtOverrides: { district: string; charge: number }[];
  freeShippingThreshold: number;
  includedWeightKg: number;
  codChargePercent: number;
  updatedAt?: Date | null;
}

const SHIPPING_KEY = 'shipping';

const defaultZones = (): ShippingZone[] =>
  SHIPPING_METHODS.map((m) => ({
    code: m.code,
    name: m.name,
    description: m.description,
    charge: m.charge,
    perKg: 0,
    estimatedDays: { ...m.estimatedDays },
    codAvailable: m.codAvailable,
    isActive: true,
  }));

export const getShippingSettings = async (): Promise<ShippingSettings> => {
  const raw = clone(await loadRaw(SHIPPING_KEY)) as Partial<ShippingSettings>;
  const storedZones = new Map((raw.zones ?? []).map((z) => [z.code, z]));
  return {
    zones: defaultZones().map((z) => ({ ...z, ...(storedZones.get(z.code) ?? {}) })),
    districtOverrides: raw.districtOverrides ?? [],
    freeShippingThreshold: raw.freeShippingThreshold ?? ENV.FREE_SHIPPING_THRESHOLD,
    includedWeightKg: raw.includedWeightKg ?? 0,
    codChargePercent: raw.codChargePercent ?? 0,
  };
};

export const updateShippingSettings = async (
  input: ShippingSettingsInput,
  actorId?: string
): Promise<ShippingSettings> => {
  const current = await getShippingSettings();
  const patches = new Map((input.zones ?? []).map((z) => [z.code, z]));
  const zones = current.zones.map((z) => {
    const p = patches.get(z.code);
    return p ? (deepMerge(z, p) as ShippingZone) : z;
  });
  if (!zones.some((z) => z.isActive)) {
    throw new AppError('At least one delivery zone must stay active', 400);
  }
  const next: ShippingSettings = {
    zones,
    districtOverrides: input.districtOverrides ?? current.districtOverrides,
    freeShippingThreshold:
      input.freeShippingThreshold === undefined ? current.freeShippingThreshold : input.freeShippingThreshold ?? 0,
    includedWeightKg: input.includedWeightKg ?? current.includedWeightKg,
    codChargePercent: input.codChargePercent ?? current.codChargePercent,
  };
  await saveRaw(SHIPPING_KEY, next as unknown as Obj, actorId);
  return getShippingSettings();
};
