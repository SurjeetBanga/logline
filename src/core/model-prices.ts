/** What a model costs, in US dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Input read from the prompt cache. */
  cacheRead: number;
  /** Input written to the prompt cache for the provider's default lifetime: five minutes for Claude, 30 for OpenAI. */
  cacheWrite: number;
  /** Input written to the prompt cache for the provider's longer lifetime: an hour for Claude, 12 for OpenAI. */
  cacheWrite1h: number;
}

/** Tokens to price, each counted once: `input` is the input neither read from nor written to the cache. */
export interface PricedTokens {
  input: number;
  output: number;
  cacheRead?: number;
  cacheWrite?: number;
  cacheWrite1h?: number;
}

/** The day the bundled prices were read from the providers' price pages. */
export const PRICES_AS_OF = '2026-12-21';

/** Claude writes to its cache at 1.25 times the input price for five minutes, or twice it for an hour. */
const claude = (input: number, output: number, cacheRead: number): ModelPrice => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWrite1h: input * 2,
});
/** Before GPT-5.6, OpenAI charges nothing extra to cache a prompt; a model without a cached price bills cached input in full. */
const openai = (input: number, cacheRead: number | undefined, output: number): ModelPrice => ({
  input,
  output,
  cacheRead: cacheRead ?? input,
  cacheWrite: input,
  cacheWrite1h: input,
});
/** From GPT-5.6 on, OpenAI writes to its cache at 1.25 times the input price for 30 minutes, or 2.5 times it for 12 hours. */
const openaiPaidWrites = (input: number, cacheRead: number, output: number): ModelPrice => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWrite1h: input * 2.5,
});

/**
 * Standard prices at {@link PRICES_AS_OF}, keyed by model name in {@link modelKey}'s form. Long-prompt, batch, fast
 * mode, and regional prices are left out, so a cost is the standard price of the tokens.
 */
const PRICES: Record<string, ModelPrice> = {
  'claude-fable-5-2': claude(8, 40, 0.2),
  'claude-mythos-5-2': claude(8, 40, 0.2),
  'claude-fable-5-1': claude(10, 50, 0.25),
  'claude-mythos-5-1': claude(10, 50, 0.25),
  'claude-fable-5': claude(10, 50, 1),
  'claude-mythos-5': claude(10, 50, 1),
  'claude-opus-5-6': claude(4, 20, 0.2),
  'claude-opus-5-5': claude(4, 20, 0.2),
  'claude-opus-5': claude(5, 25, 0.5),
  'claude-opus-4-8': claude(5, 25, 0.5),
  'claude-opus-4-7': claude(5, 25, 0.5),
  'claude-opus-4-6': claude(5, 25, 0.5),
  'claude-opus-4-5': claude(5, 25, 0.5),
  'claude-opus-4-1': claude(15, 75, 1.5),
  'claude-opus-4': claude(15, 75, 1.5),
  'claude-sonnet-5-6': claude(2, 10, 0.1),
  'claude-sonnet-5-5': claude(2, 10, 0.1),
  'claude-sonnet-5': claude(2, 10, 0.2),
  'claude-sonnet-4-6': claude(3, 15, 0.3),
  'claude-sonnet-4-5': claude(3, 15, 0.3),
  'claude-sonnet-4': claude(3, 15, 0.3),
  'claude-haiku-5-5': claude(0.1, 0.5, 0.01),
  'claude-haiku-4-5': claude(1, 5, 0.1),
  'gpt-6-3-astra': openaiPaidWrites(8, 0.4, 40),
  'gpt-6-2-astra': openaiPaidWrites(8, 0.4, 40),
  'gpt-6-astra': openaiPaidWrites(10, 1, 50),
  'gpt-6-2-sol': openaiPaidWrites(2, 0.1, 10),
  'gpt-6-1-sol': openaiPaidWrites(2, 0.1, 10),
  'gpt-6-sol': openaiPaidWrites(2, 0.2, 10),
  'gpt-6-1-terra': openaiPaidWrites(1, 0.05, 5),
  'gpt-6-luna': openaiPaidWrites(0.1, 0.01, 0.5),
  'gpt-5-6-sol': openaiPaidWrites(5, 0.5, 30),
  'gpt-5-6-terra': openaiPaidWrites(2, 0.2, 12),
  'gpt-5-6-luna': openaiPaidWrites(0.2, 0.02, 1.2),
  'gpt-5-5': openai(5, 0.5, 30),
  'gpt-5-5-pro': openai(30, undefined, 180),
  'gpt-5-4': openai(2.5, 0.25, 15),
  'gpt-5-4-pro': openai(30, undefined, 180),
  'gpt-5-4-mini': openai(0.75, 0.075, 4.5),
  'gpt-5-4-nano': openai(0.2, 0.02, 1.25),
  'gpt-5-3-codex': openai(1.75, 0.175, 14),
  'gpt-5-2': openai(1.75, 0.175, 14),
  'gpt-5-2-pro': openai(21, undefined, 168),
  'gpt-5-1': openai(1.25, 0.125, 10),
  'gpt-4-1': openai(2, 0.5, 8),
  'gpt-4-1-mini': openai(0.4, 0.1, 1.6),
  'gpt-4o': openai(2.5, 1.25, 10),
  'gpt-4o-mini': openai(0.15, 0.075, 0.6),
};

/** A Bedrock version after a date, as in `-20251001-v1:0`, a Vertex `@20251001`, or `-latest`. */
const SUFFIXES = /(?:(?:-|@)\d{8}|-\d{4}-\d{2}-\d{2})?(?:-v\d+(?::\d+)?)?(?:-latest)?$/;

/**
 * A model name as the price table keys it: lower case, without a provider or region prefix, a date or version
 * suffix, or a context-window tag, and with dots in version numbers written as dashes. `us.anthropic.claude-opus-4-8-v1:0`,
 * `global.anthropic.claude-opus-4-8`, `anthropic/claude-opus-4.8`, and `claude-opus-4-8[1m]` are all `claude-opus-4-8`.
 */
export function modelKey(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/^(?:[a-z-]+\.)?anthropic\./, '')
    .replace(/\[[^\]]*\]$/, '')
    .replace(SUFFIXES, '')
    .replace(/(\d)\.(?=\d)/g, '$1-');
}

/** Prices the person set, by model name in any of the forms {@link modelKey} accepts. */
export type PriceOverrides = Readonly<Record<string, Partial<ModelPrice>>>;

const finite = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** A price the person set: input and output are needed; a cache price left out is the input price. */
function overridden(price: Partial<ModelPrice> | undefined): ModelPrice | undefined {
  if (!price || !finite(price.input) || !finite(price.output)) return undefined;
  const { input, output } = price;
  const or = (value: unknown) => (finite(value) ? value : input);
  return {
    input,
    output,
    cacheRead: or(price.cacheRead),
    cacheWrite: or(price.cacheWrite),
    cacheWrite1h: finite(price.cacheWrite1h) ? price.cacheWrite1h : or(price.cacheWrite),
  };
}

/** A percentage off the bundled prices: one for every provider, or by provider (`anthropic`, `openai`, `*` for the rest). */
export type PriceDiscount = number | Readonly<Record<string, number>>;

/** Whose model a price table key is. */
export function providerOf(key: string): 'anthropic' | 'openai' | undefined {
  if (key.startsWith('claude-')) return 'anthropic';
  return /^(?:gpt-|o\d|chatgpt-)/.test(key) ? 'openai' : undefined;
}

const percent = (value: unknown) => (finite(value) ? Math.min(100, value) : 0);

/** What is left of a bundled price after the discount for its provider, as a share. */
function discounted(discount: PriceDiscount | undefined, key: string): number {
  if (discount === undefined) return 1;
  if (typeof discount === 'number') return 1 - percent(discount) / 100;
  const provider = providerOf(key);
  const off = provider && Object.hasOwn(discount, provider) ? discount[provider] : discount['*'];
  return 1 - percent(off) / 100;
}

const scaled = (price: ModelPrice, share: number): ModelPrice =>
  share === 1
    ? price
    : {
        input: price.input * share,
        output: price.output * share,
        cacheRead: price.cacheRead * share,
        cacheWrite: price.cacheWrite * share,
        cacheWrite1h: price.cacheWrite1h * share,
      };

/**
 * Builds the lookup once per change of the person's prices. A price they set is used as it is; a bundled price has
 * their discount for its provider taken off.
 */
export function priceTable(
  overrides: PriceOverrides = {},
  discount?: PriceDiscount,
): (model: string | undefined) => ModelPrice | undefined {
  const own = new Map<string, ModelPrice>();
  for (const [name, price] of Object.entries(overrides)) {
    const parsed = overridden(price);
    if (parsed) own.set(modelKey(name), parsed);
  }
  const bundled = (key: string) => {
    const price = Object.hasOwn(PRICES, key) ? PRICES[key] : undefined;
    return price && scaled(price, discounted(discount, key));
  };
  return (model) => {
    if (!model) return undefined;
    const key = modelKey(model);
    // A Codex variant without a price of its own costs what its base model does, and a mini one what the base's mini does.
    const base = key.replace(/-codex(?:(-mini)|-[a-z]+)?$/, '$1');
    return own.get(key) ?? bundled(key) ?? own.get(base) ?? bundled(base);
  };
}

/** `logline.aiUsage.showCost`, `.prices`, and `.discount`, as read from the settings. */
export interface CostSettings {
  showCost?: boolean;
  prices?: PriceOverrides;
  discount?: PriceDiscount;
}

/** Cost settings read back from the editor or a message, with anything malformed dropped. */
export function readCostSettings(showCost: unknown, prices: unknown, discount: unknown): CostSettings {
  const settings: CostSettings = {};
  if (showCost === false) settings.showCost = false;
  if (prices && typeof prices === 'object' && !Array.isArray(prices)) {
    const valid = Object.entries(prices as Record<string, unknown>).filter(
      (entry): entry is [string, Partial<ModelPrice>] => overridden(entry[1] as Partial<ModelPrice>) !== undefined,
    );
    if (valid.length) settings.prices = Object.fromEntries(valid);
  }
  if (finite(discount) && discount > 0) settings.discount = Math.min(100, discount);
  else if (discount && typeof discount === 'object' && !Array.isArray(discount)) {
    const valid = Object.entries(discount as Record<string, unknown>).filter(
      (entry): entry is [string, number] => finite(entry[1]) && entry[1] > 0,
    );
    if (valid.length) settings.discount = Object.fromEntries(valid.map(([key, value]) => [key, Math.min(100, value)]));
  }
  return settings;
}

/** How costs are worked out: whether they are shown, the lookup, and whether the person changed any price. */
export interface Pricing {
  show: boolean;
  /** The person set a price or a discount. */
  custom: boolean;
  price: (model?: string) => ModelPrice | undefined;
}

export function pricing(settings: CostSettings = {}): Pricing {
  return {
    show: settings.showCost !== false,
    custom: !!settings.prices || !!settings.discount,
    price: priceTable(settings.prices, settings.discount),
  };
}

/** Where a cost's prices came from, as a hover or a tooltip says it. */
export function pricesNote(costs: Pick<Pricing, 'custom'>): string {
  return costs.custom
    ? `At your prices and discounts, and API prices of ${PRICES_AS_OF} for the rest`
    : `At API prices of ${PRICES_AS_OF}`;
}

/** What each kind of token cost, in US dollars: cache writes of both lifetimes together. */
export function costParts(
  tokens: PricedTokens,
  price: ModelPrice,
): { input: number; output: number; cacheRead: number; cacheWrite: number } {
  return {
    input: (tokens.input * price.input) / 1_000_000,
    output: (tokens.output * price.output) / 1_000_000,
    cacheRead: ((tokens.cacheRead ?? 0) * price.cacheRead) / 1_000_000,
    cacheWrite:
      ((tokens.cacheWrite ?? 0) * price.cacheWrite + (tokens.cacheWrite1h ?? 0) * price.cacheWrite1h) / 1_000_000,
  };
}

/** What `tokens` cost at `price`, in US dollars. */
export function costOf(tokens: PricedTokens, price: ModelPrice): number {
  return (
    (tokens.input * price.input +
      tokens.output * price.output +
      (tokens.cacheRead ?? 0) * price.cacheRead +
      (tokens.cacheWrite ?? 0) * price.cacheWrite +
      (tokens.cacheWrite1h ?? 0) * price.cacheWrite1h) /
    1_000_000
  );
}

/** Tokens by the model that spent them. */
export type ModelTokens = Readonly<Record<string, PricedTokens>>;

const spent = (tokens: PricedTokens) =>
  tokens.input + tokens.output + (tokens.cacheRead ?? 0) + (tokens.cacheWrite ?? 0) + (tokens.cacheWrite1h ?? 0);

/** What tokens cost, each kind apart, and how many of them are of a model with no price. */
export interface TokensCost {
  cost: number;
  unpriced: number;
  input: number;
  output: number;
  cacheRead: number;
  /** Cache writes of both lifetimes. */
  cacheWrite: number;
}

/** What tokens of several models cost, and how many of them are of a model with no price. */
export function tokensCost(models: ModelTokens, price: (model?: string) => ModelPrice | undefined): TokensCost {
  const total: TokensCost = { cost: 0, unpriced: 0, input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
  for (const [model, tokens] of Object.entries(models)) {
    const found = price(model);
    if (!found) {
      total.unpriced += spent(tokens);
      continue;
    }
    const parts = costParts(tokens, found);
    total.input += parts.input;
    total.output += parts.output;
    total.cacheRead += parts.cacheRead;
    total.cacheWrite += parts.cacheWrite;
    total.cost += parts.input + parts.output + parts.cacheRead + parts.cacheWrite;
  }
  return total;
}

/**
 * What `models` holds for `model`, added as nothing yet when it holds none. A model's name comes from a transcript,
 * so one named `__proto__` is kept as an entry of its own rather than reaching `Object.prototype`.
 */
export function modelTotal(models: Record<string, Required<PricedTokens>>, model: string): Required<PricedTokens> {
  if (Object.hasOwn(models, model)) return models[model];
  const total = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 };
  Object.defineProperty(models, model, { value: total, enumerable: true, writable: true, configurable: true });
  return total;
}

/** Adds `tokens` to what `models` holds for `model`. */
export function addTokens(models: Record<string, Required<PricedTokens>>, model: string, tokens: PricedTokens): void {
  const total = modelTotal(models, model);
  total.input += tokens.input;
  total.output += tokens.output;
  total.cacheRead += tokens.cacheRead ?? 0;
  total.cacheWrite += tokens.cacheWrite ?? 0;
  total.cacheWrite1h += tokens.cacheWrite1h ?? 0;
}

/** `$0.0042`, `$0.31`, `$4.20`, `$43`, `$1.2k`: enough digits to compare, none that look precise. */
export function dollars(amount: number): string {
  if (amount <= 0) return '$0';
  if (amount < 0.0001) return '<$0.0001';
  if (amount < 0.01) return `$${Number(amount.toPrecision(2))}`;
  if (amount < 9.995) return `$${amount.toFixed(2)}`;
  if (amount < 999.5) return `$${Math.round(amount)}`;
  return `$${(amount / 1000).toFixed(1).replace(/\.0$/, '')}k`;
}
