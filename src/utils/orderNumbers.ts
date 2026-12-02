import crypto from 'crypto';
import { nextSequence } from '../models/counter.model';
import { ENV } from '../config/env';

const datePart = (d = new Date()): string => {
  const yy = String(d.getUTCFullYear()).slice(-2);
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
};

const sequenced = async (prefix: string): Promise<string> => {
  const day = datePart();
  const seq = await nextSequence(`${prefix}-${day}`);
  return `${prefix}-${day}-${String(seq).padStart(4, '0')}`;
};

/** e.g. OC-261121-0001 */
export const generateOrderNumber = (): Promise<string> =>
  sequenced(ENV.ORDER_NUMBER_PREFIX);
/** e.g. RT-261121-0001 */
export const generateReturnNumber = (): Promise<string> => sequenced('RT');
/** e.g. RF-261121-0001 */
export const generateRefundNumber = (): Promise<string> => sequenced('RF');
/** e.g. CM-261121-0001 (contact messages) */
export const generateContactNumber = (): Promise<string> => sequenced('CM');
/** e.g. PO-261121-0001 (pre-orders) */
export const generatePreOrderNumber = (): Promise<string> => sequenced('PO');

/** Unguessable payment reference sent to gateways. */
export const generatePaymentTransactionId = (): string =>
  `TXN${Date.now().toString(36).toUpperCase()}${crypto
    .randomBytes(5)
    .toString('hex')
    .toUpperCase()}`;

export const roundMoney = (n: number): number => Math.round(n * 100) / 100;
