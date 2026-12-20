/** What a model costs, in US dollars per million tokens. */
export interface ModelPrice {
  input: number;
  output: number;
  /** Input read from the prompt cache. */
  cacheRead: number;
  /** Input written to the prompt cache for five minutes, or by a provider with one cache lifetime. */
  cacheWrite: number;
  /** Input written to the prompt cache for an hour. */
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
export const PRICES_AS_OF = '2026-12-19';

/** Claude writes to its cache at 1.25 times the input price for five minutes, or twice it for an hour. */
const claude = (input: number, output: number, cacheRead: number): ModelPrice => ({
  input,
  output,
  cacheRead,
  cacheWrite: input * 1.25,
  cacheWrite1h: input * 2,
});
/** OpenAI charges nothing extra to cache a prompt; a model without a cached price bills cached input in full. */
const openai = (input: number, cacheRead: number | undefined, output: number): ModelPrice => ({
  input,
  output,
  cacheRead: cacheRead ?? input,
  cacheWrite: input,
  cacheWrite1h: input,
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
  'claude-opus-5-5': claude(4, 20, 0.2),
  'claude-opus-5': claude(5, 25, 0.5),
  'claude-opus-4-8': claude(5, 25, 0.5),
  'claude-opus-4-7': claude(5, 25, 0.5),
  'claude-opus-4-6': claude(5, 25, 0.5),
  'claude-opus-4-5': claude(5, 25, 0.5),
  'claude-opus-4-1': claude(15, 75, 1.5),
  'claude-opus-4': claude(15, 75, 1.5),
  'claude-sonnet-5-5': claude(2, 10, 0.1),
  'claude-sonnet-5': claude(2, 10, 0.2),
  'claude-sonnet-4-6': claude(3, 15, 0.3),
  'claude-sonnet-4-5': claude(3, 15, 0.3),
  'claude-sonnet-4': claude(3, 15, 0.3),
  'claude-haiku-5-5': claude(0.1, 0.5, 0.01),
  'claude-haiku-4-5': claude(1, 5, 0.1),
  'gpt-6-3-astra': openai(8, 0.4, 40),
  'gpt-6-2-astra': openai(8, 0.4, 40),
  'gpt-6-astra': openai(10, 1, 50),
  'gpt-6-2-sol': openai(2, 0.1, 10),
  'gpt-6-1-sol': openai(2, 0.1, 10),
  'gpt-6-sol': openai(2, 0.2, 10),
  'gpt-6-1-terra': openai(1, 0.05, 5),
  'gpt-6-luna': openai(0.1, 0.01, 0.5),
  'gpt-5-6-sol': openai(5, 0.5, 30),
  'gpt-5-6-terra': openai(2, 0.2, 12),
  'gpt-5-6-luna': openai(0.2, 0.02, 1.2),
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
 * `anthropic/claude-opus-4.8`, and `claude-opus-4-8[1m]` are all `claude-opus-4-8`.
 */
export function modelKey(model: string): string {
  return model
    .trim()
    .toLowerCase()
    .replace(/^.*\//, '')
    .replace(/^(?:[a-z]{2,4}\.)?anthropic\./, '')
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

/** Builds the lookup once per change of the person's prices. */
export function priceTable(overrides: PriceOverrides = {}): (model: string | undefined) => ModelPrice | undefined {
  const own = new Map<string, ModelPrice>();
  for (const [name, price] of Object.entries(overrides)) {
    const parsed = overridden(price);
    if (parsed) own.set(modelKey(name), parsed);
  }
  return (model) => {
    if (!model) return undefined;
    const key = modelKey(model);
    // A Codex variant without a price of its own costs what its base model does.
    const base = key.replace(/-codex(?:-[a-z]+)?$/, '');
    return own.get(key) ?? PRICES[key] ?? own.get(base) ?? PRICES[base];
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

/** What tokens of several models cost, and how many of them are of a model with no price. */
export function tokensCost(
  models: ModelTokens,
  price: (model?: string) => ModelPrice | undefined,
): { cost: number; unpriced: number } {
  let cost = 0;
  let unpriced = 0;
  for (const [model, tokens] of Object.entries(models)) {
    const found = price(model);
    if (found) cost += costOf(tokens, found);
    else unpriced += spent(tokens);
  }
  return { cost, unpriced };
}

/** Adds `tokens` to what `models` holds for `model`. */
export function addTokens(models: Record<string, Required<PricedTokens>>, model: string, tokens: PricedTokens): void {
  const total = (models[model] ??= { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, cacheWrite1h: 0 });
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
