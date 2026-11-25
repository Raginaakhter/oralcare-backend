import { ENV } from '../../config/env';
import { AppError } from '../../utils/AppError';
import type { PaymentGateway } from './gateway';
import { mockGateway } from './mock.gateway';

const REGISTRY: Record<string, PaymentGateway> = {
  mock: mockGateway,
};

/** The gateway configured for new online payments. */
export const getActiveGateway = (): PaymentGateway => {
  const gw = REGISTRY[ENV.PAYMENT_GATEWAY];
  if (!gw) throw new AppError('Online payment is not available at the moment', 503);
  return gw;
};

/** Looks up a gateway by name for callbacks; only the configured one is accepted. */
export const getGatewayByName = (name: string): PaymentGateway => {
  if (name !== ENV.PAYMENT_GATEWAY || !REGISTRY[name]) {
    throw new AppError('Unknown payment provider', 400);
  }
  return REGISTRY[name];
};
