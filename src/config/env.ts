import dotenv from 'dotenv';

dotenv.config();

type NodeEnv = 'development' | 'production' | 'test';
type SameSite = 'lax' | 'strict' | 'none';

const parsePort = (raw: string | undefined, fallback: number): number => {
  if (!raw) return fallback;
  const port = Number(raw);
  if (!Number.isInteger(port) || port <= 0 || port > 65535) {
    throw new Error(`Invalid PORT value: "${raw}" (must be an integer 1-65535)`);
  }
  return port;
};

const parseNodeEnv = (raw: string | undefined): NodeEnv => {
  const value = (raw ?? 'development') as NodeEnv;
  if (value !== 'development' && value !== 'production' && value !== 'test') {
    throw new Error(
      `Invalid NODE_ENV: "${raw}" (expected development | production | test)`
    );
  }
  return value;
};

const parseSameSite = (raw: string | undefined, fallback: SameSite): SameSite => {
  const value = (raw ?? fallback).toLowerCase() as SameSite;
  if (value !== 'lax' && value !== 'strict' && value !== 'none') {
    throw new Error(`Invalid COOKIE_SAMESITE: "${raw}"`);
  }
  return value;
};

const parsePositiveInt = (
  name: string,
  raw: string | undefined,
  fallback: number
): number => {
  if (!raw) return fallback;
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`Invalid ${name}: "${raw}" (must be positive integer)`);
  }
  return n;
};

const parseNonNegativeNumber = (
  name: string,
  raw: string | undefined,
  fallback: number
): number => {
  if (raw === undefined || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid ${name}: "${raw}" (must be a non-negative number)`);
  }
  return n;
};

type PaymentGatewayName = 'mock' | 'none';

const parsePaymentGateway = (
  raw: string | undefined,
  nodeEnv: NodeEnv
): PaymentGatewayName => {
  const fallback: PaymentGatewayName = nodeEnv === 'production' ? 'none' : 'mock';
  const value = (raw?.trim().toLowerCase() || fallback) as PaymentGatewayName;
  if (value !== 'mock' && value !== 'none') {
    throw new Error(`Invalid PAYMENT_GATEWAY: "${raw}" (expected mock | none)`);
  }
  if (value === 'mock' && nodeEnv === 'production') {
    throw new Error('PAYMENT_GATEWAY=mock is not allowed in production');
  }
  return value;
};

const requireEnv = (name: string, value: string | undefined): string => {
  if (!value || value.trim() === '' || value.includes('<') || value.includes('>')) {
    throw new Error(
      `Missing or placeholder-only env var: ${name}. Check your .env file.`
    );
  }
  return value;
};

const requireSecret = (name: string, value: string | undefined): string => {
  const v = requireEnv(name, value);
  if (v.length < 32) {
    throw new Error(
      `${name} is too short (${v.length} chars). Use at least 32 characters.`
    );
  }
  return v;
};

const NODE_ENV = parseNodeEnv(process.env.NODE_ENV);
const PORT = parsePort(process.env.PORT, 5000);

export const ENV = {
  PORT,
  NODE_ENV,
  MONGODB_URI: requireEnv('MONGODB_URI', process.env.MONGODB_URI),
  MONGODB_URI_TEST: process.env.MONGODB_URI_TEST?.trim() || '',
  // Defaults: the live storefront in production, the local Next.js dev server otherwise.
  CLIENT_URL:
    process.env.CLIENT_URL?.trim() || (NODE_ENV === 'production' ? 'https://oralcarebd.com' : 'http://localhost:3000'),
  // Extra allowed browser origins, comma-separated (e.g. https://oralcarebd.com,https://www.oralcarebd.com).
  CORS_ORIGINS: (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),

  ACCESS_TOKEN_SECRET: requireSecret(
    'ACCESS_TOKEN_SECRET',
    process.env.ACCESS_TOKEN_SECRET
  ),
  REFRESH_TOKEN_SECRET: requireSecret(
    'REFRESH_TOKEN_SECRET',
    process.env.REFRESH_TOKEN_SECRET
  ),
  ACCESS_TOKEN_TTL: process.env.ACCESS_TOKEN_TTL?.trim() || '15m',
  REFRESH_TOKEN_TTL_DAYS: parsePositiveInt(
    'REFRESH_TOKEN_TTL_DAYS',
    process.env.REFRESH_TOKEN_TTL_DAYS,
    7
  ),
  EMAIL_VERIFICATION_TTL_MIN: parsePositiveInt(
    'EMAIL_VERIFICATION_TTL_MIN',
    process.env.EMAIL_VERIFICATION_TTL_MIN,
    30
  ),
  // ---- Email (Resend) ----
  // Without a key, emails are only logged to the console.
  RESEND_API_KEY: process.env.RESEND_API_KEY?.trim() || '',
  // Must use a domain verified in Resend. The default sandbox sender can only
  // deliver to the Resend account owner's own inbox.
  MAIL_FROM: process.env.MAIL_FROM?.trim() || 'OralCare <onboarding@resend.dev>',
  PASSWORD_RESET_OTP_TTL_MIN: parsePositiveInt(
    'PASSWORD_RESET_OTP_TTL_MIN',
    process.env.PASSWORD_RESET_OTP_TTL_MIN,
    10
  ),
  JWT_ISSUER: process.env.JWT_ISSUER?.trim() || 'oralcare-api',
  JWT_AUDIENCE: process.env.JWT_AUDIENCE?.trim() || 'oralcare-client',
  BCRYPT_ROUNDS: parsePositiveInt('BCRYPT_ROUNDS', process.env.BCRYPT_ROUNDS, 12),

  COOKIE_DOMAIN: process.env.COOKIE_DOMAIN?.trim() || undefined,
  COOKIE_SAMESITE: parseSameSite(process.env.COOKIE_SAMESITE, 'lax'),

  ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY?.trim() || '',
  CLAUDE_MODEL: process.env.CLAUDE_MODEL?.trim() || 'claude-opus-5-5',

  /**
   * Absolute folder for uploaded images (banner/, product/, ...). Keep it outside
   * the frontend and backend code folders on the server so deploys never touch it,
   * e.g. /var/www/oralcarebd/uploads. Empty = <backend folder>/uploads.
   */
  UPLOAD_DIR: process.env.UPLOAD_DIR?.trim() || '',

  /**
   * Cloudinary image hosting. When all three are set, every upload is stored on
   * Cloudinary (under CLOUDINARY_FOLDER/uploads/<category>/) instead of UPLOAD_DIR.
   */
  CLOUDINARY_CLOUD_NAME: process.env.CLOUDINARY_CLOUD_NAME?.trim() || '',
  CLOUDINARY_API_KEY: process.env.CLOUDINARY_API_KEY?.trim() || '',
  CLOUDINARY_API_SECRET: process.env.CLOUDINARY_API_SECRET?.trim() || '',
  CLOUDINARY_FOLDER: (process.env.CLOUDINARY_FOLDER?.trim() || 'oralcarebd').replace(/^\/+|\/+$/g, ''),

  // ---- Orders / store ----
  API_PUBLIC_URL:
    process.env.API_PUBLIC_URL?.trim().replace(/\/+$/, '') ||
    (NODE_ENV === 'production' ? 'https://api.oralcarebd.com' : `http://localhost:${PORT}`),
  STORE_NAME: process.env.STORE_NAME?.trim() || 'OralCare',
  STORE_EMAIL: process.env.STORE_EMAIL?.trim() || '',
  STORE_PHONE: process.env.STORE_PHONE?.trim() || '',
  STORE_ADDRESS: process.env.STORE_ADDRESS?.trim() || '',
  CURRENCY: process.env.CURRENCY?.trim() || 'BDT',
  ORDER_NUMBER_PREFIX: process.env.ORDER_NUMBER_PREFIX?.trim() || 'OC',
  RETURN_WINDOW_DAYS: parsePositiveInt(
    'RETURN_WINDOW_DAYS',
    process.env.RETURN_WINDOW_DAYS,
    7
  ),
  ONLINE_PAYMENT_TIMEOUT_MIN: parsePositiveInt(
    'ONLINE_PAYMENT_TIMEOUT_MIN',
    process.env.ONLINE_PAYMENT_TIMEOUT_MIN,
    60
  ),

  // ---- Shipping ----
  SHIPPING_INSIDE_DHAKA_CHARGE: parseNonNegativeNumber(
    'SHIPPING_INSIDE_DHAKA_CHARGE',
    process.env.SHIPPING_INSIDE_DHAKA_CHARGE,
    60
  ),
  SHIPPING_OUTSIDE_DHAKA_CHARGE: parseNonNegativeNumber(
    'SHIPPING_OUTSIDE_DHAKA_CHARGE',
    process.env.SHIPPING_OUTSIDE_DHAKA_CHARGE,
    120
  ),
  SHIPPING_EXPRESS_CHARGE: parseNonNegativeNumber(
    'SHIPPING_EXPRESS_CHARGE',
    process.env.SHIPPING_EXPRESS_CHARGE,
    150
  ),
  // 0 disables free shipping.
  FREE_SHIPPING_THRESHOLD: parseNonNegativeNumber(
    'FREE_SHIPPING_THRESHOLD',
    process.env.FREE_SHIPPING_THRESHOLD,
    0
  ),

  // ---- Payments ----
  PAYMENT_GATEWAY: parsePaymentGateway(process.env.PAYMENT_GATEWAY, NODE_ENV),
  PAYMENT_WEBHOOK_SECRET:
    process.env.PAYMENT_WEBHOOK_SECRET?.trim() ||
    (NODE_ENV === 'production' ? '' : 'dev-only-mock-payment-webhook-secret'),

  // ---- Store settings ----
  // Encrypts secrets saved from the Settings page (payment gateway keys, SMS key...).
  // If empty, a key is derived from REFRESH_TOKEN_SECRET (changing that secret then
  // makes saved secrets unreadable, so set this explicitly in production).
  SETTINGS_ENCRYPTION_KEY: process.env.SETTINGS_ENCRYPTION_KEY?.trim() || '',
  // Hour (0-23, Asia/Dhaka) when the daily sales summary email goes out.
  DAILY_SUMMARY_HOUR: Math.min(23, parseNonNegativeNumber('DAILY_SUMMARY_HOUR', process.env.DAILY_SUMMARY_HOUR, 23)),
  // Carts untouched for this long count as abandoned.
  ABANDONED_CART_MINUTES: parsePositiveInt(
    'ABANDONED_CART_MINUTES',
    process.env.ABANDONED_CART_MINUTES,
    60
  ),

  // ---- Steadfast Courier ----
  STEADFAST_BASE_URL:
    process.env.STEADFAST_BASE_URL?.trim().replace(/\/+$/, '') ||
    'https://portal.packzy.com/api/v1',
  STEADFAST_API_KEY: process.env.STEADFAST_API_KEY?.trim() || '',
  STEADFAST_SECRET_KEY: process.env.STEADFAST_SECRET_KEY?.trim() || '',
  STEADFAST_TRACKING_URL:
    process.env.STEADFAST_TRACKING_URL?.trim() || 'https://steadfast.com.bd/t/{code}',
} as const;

if (ENV.ACCESS_TOKEN_SECRET === ENV.REFRESH_TOKEN_SECRET) {
  throw new Error(
    'ACCESS_TOKEN_SECRET and REFRESH_TOKEN_SECRET must be different values'
  );
}

export const isProd = ENV.NODE_ENV === 'production';
export const isTest = ENV.NODE_ENV === 'test';
