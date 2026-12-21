import { USAGE_HISTORY, type UsageWindow } from '../core/agents/usage-ledger';
import { pricing, readCostSettings, type CostSettings, type Pricing } from '../core/model-prices';
import type { Settings } from '../core/settings';

/** `logline.aiUsage.showCost`, `.prices`, and `.discount`, with anything malformed dropped. */
export function costSettings(config: Settings): CostSettings {
  return readCostSettings(
    config.get<unknown>('aiUsage.showCost', true),
    config.get<unknown>('aiUsage.prices', {}),
    config.get<unknown>('aiUsage.discount', 0),
  );
}

let last: { key: string; pricing: Pricing } | undefined;

/** How costs are worked out now: built again only when the settings change. */
export function currentPricing(config: Settings): Pricing {
  const settings = costSettings(config);
  const key = JSON.stringify(settings);
  if (last?.key !== key) last = { key, pricing: pricing(settings) };
  return last.pricing;
}

/** `logline.aiUsage.history` and `.monthStartDay`, each its default when it is not one of its choices. */
export function usageWindow(config: Settings): UsageWindow {
  const history = config.get<unknown>('aiUsage.history', 'month');
  const day = config.get<unknown>('aiUsage.monthStartDay', 1);
  return {
    history: USAGE_HISTORY.find((choice) => choice === history) ?? 'month',
    monthStart: typeof day === 'number' && Number.isInteger(day) && day >= 1 && day <= 28 ? day : 1,
  };
}
