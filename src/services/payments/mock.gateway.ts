import crypto from 'crypto';
import { ENV } from '../../config/env';
import { AppError } from '../../utils/AppError';
import type { PaymentGateway, GatewayVerifyResult } from './gateway';

/**
 * Development/test gateway. Payloads are authenticated with an HMAC over
 * `transactionId|status|amount` using PAYMENT_WEBHOOK_SECRET.
 * Refused in production by env validation.
 */
export const signMockPayload = (
  transactionId: string,
  status: 'success' | 'failed',
  amount: number
): string =>
  crypto
    .createHmac('sha256', ENV.PAYMENT_WEBHOOK_SECRET)
    .update(`${transactionId}|${status}|${amount.toFixed(2)}`)
    .digest('hex');

export const buildMockPayload = (
  transactionId: string,
  status: 'success' | 'failed',
  amount: number
): Record<string, string> => ({
  transactionId,
  status,
  amount: amount.toFixed(2),
  gatewayTransactionId: `MOCK-${transactionId}`,
  signature: signMockPayload(transactionId, status, amount),
});

const safeEqual = (a: string, b: string): boolean => {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);
};

export const mockGateway: PaymentGateway = {
  name: 'mock',

  async initialize({ payment }) {
    return {
      sessionId: `MOCKSESS-${payment.transactionId}`,
      redirectUrl: `${ENV.API_PUBLIC_URL}/api/v1/payments/mock/checkout/${payment.transactionId}`,
    };
  },

  async verify(payload): Promise<GatewayVerifyResult> {
    const transactionId = String(payload.transactionId ?? '');
    const status = String(payload.status ?? '');
    const amount = Number(payload.amount);
    const signature = String(payload.signature ?? '');
    if (!transactionId || (status !== 'success' && status !== 'failed') || !Number.isFinite(amount)) {
      throw new AppError('Malformed payment payload', 400);
    }
    if (!safeEqual(signature, signMockPayload(transactionId, status, amount))) {
      throw new AppError('Invalid payment signature', 400);
    }
    return {
      transactionId,
      status: status === 'success' ? 'paid' : 'failed',
      amount,
      gatewayTransactionId:
        typeof payload.gatewayTransactionId === 'string' ? payload.gatewayTransactionId : undefined,
      failureReason: status === 'failed' ? String(payload.reason ?? 'Payment declined') : undefined,
      raw: payload,
    };
  },
};
