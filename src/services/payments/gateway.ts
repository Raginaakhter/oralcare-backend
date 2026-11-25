import type { IPayment } from '../../models/payment.model';
import type { IOrder } from '../../models/order.model';

/**
 * Contract every online payment provider implements.
 *
 * To add a real gateway (SSLCommerz, bKash, Nagad, …):
 *   1. implement this interface in ./<provider>.gateway.ts
 *   2. add the name to PAYMENT_PROVIDERS (order.config.ts) and PAYMENT_GATEWAY (env.ts)
 *   3. register it in ./index.ts
 * Order logic does not change.
 */
export interface GatewayInitInput {
  payment: IPayment;
  order: IOrder;
  urls: { success: string; failure: string; cancel: string; ipn: string };
}

export interface GatewayInitResult {
  sessionId: string;
  redirectUrl: string;
  raw?: unknown;
}

export interface GatewayVerifyResult {
  /** Our transactionId (tran_id) the gateway is reporting on. */
  transactionId: string;
  status: 'paid' | 'failed' | 'pending';
  amount?: number;
  currency?: string;
  gatewayTransactionId?: string;
  failureReason?: string;
  raw?: unknown;
}

export interface PaymentGateway {
  readonly name: 'mock';
  initialize(input: GatewayInitInput): Promise<GatewayInitResult>;
  /**
   * Authoritatively verifies a callback / redirect payload. Implementations
   * must NOT trust the payload's own status field without validating it
   * (signature check or server-to-server validation API call).
   */
  verify(payload: Record<string, unknown>): Promise<GatewayVerifyResult>;
}
