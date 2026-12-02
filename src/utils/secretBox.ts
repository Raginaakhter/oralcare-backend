import crypto from 'crypto';
import { ENV } from '../config/env';

/**
 * AES-256-GCM encryption for secrets stored in the database (payment gateway
 * keys, SMS API key, ...). Stored form: "enc:v1:<iv>:<tag>:<ciphertext>" (base64).
 */
const PREFIX = 'enc:v1:';

const key = (): Buffer =>
  crypto
    .createHash('sha256')
    .update(ENV.SETTINGS_ENCRYPTION_KEY || `oralcare-settings:${ENV.REFRESH_TOKEN_SECRET}`)
    .digest();

export const isEncrypted = (v: unknown): v is string => typeof v === 'string' && v.startsWith(PREFIX);

export const encryptSecret = (plain: string): string => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key(), iv);
  const data = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('base64')}:${tag.toString('base64')}:${data.toString('base64')}`;
};

/** Returns '' when the value cannot be decrypted (e.g. the key changed). */
export const decryptSecret = (stored: string): string => {
  if (!isEncrypted(stored)) return stored;
  try {
    const [iv, tag, data] = stored.slice(PREFIX.length).split(':');
    const decipher = crypto.createDecipheriv('aes-256-gcm', key(), Buffer.from(iv, 'base64'));
    decipher.setAuthTag(Buffer.from(tag, 'base64'));
    return Buffer.concat([decipher.update(Buffer.from(data, 'base64')), decipher.final()]).toString('utf8');
  } catch {
    return '';
  }
};

export const SECRET_MASK = '••••••••';

/** What the dashboard sees instead of a secret: a mask plus the last 4 characters. */
export const maskSecret = (stored: string | undefined | null): string => {
  if (!stored) return '';
  const plain = decryptSecret(stored);
  if (!plain) return SECRET_MASK;
  return `${SECRET_MASK}${plain.length > 8 ? plain.slice(-4) : ''}`;
};

export const isMasked = (v: unknown): boolean => typeof v === 'string' && v.startsWith(SECRET_MASK);
