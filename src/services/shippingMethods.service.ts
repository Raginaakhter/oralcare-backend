import { ENV } from '../config/env';
import { getShippingSettings } from './settings.service';

/** A delivery option as the storefront sees it (shape of GET /shipping/methods). */
export interface ShippingMethodView {
  code: string;
  name: string;
  description: string;
  charge: number;
  perKg: number;
  estimatedDays: { min: number; max: number };
  codAvailable: boolean;
}

/** Active delivery zones and the rules the storefront needs to show charges. */
export const listShippingMethods = async () => {
  const s = await getShippingSettings();
  const methods: ShippingMethodView[] = s.zones
    .filter((z) => z.isActive)
    .map((z) => ({
      code: z.code,
      name: z.name,
      description: z.description,
      charge: z.charge,
      perKg: z.perKg,
      estimatedDays: z.estimatedDays,
      codAvailable: z.codAvailable,
    }));
  return {
    methods,
    freeShippingThreshold: s.freeShippingThreshold || null,
    includedWeightKg: s.includedWeightKg,
    codChargePercent: s.codChargePercent,
    districtOverrides: s.districtOverrides,
    currency: ENV.CURRENCY,
  };
};
