/**
 * Pre-submission cost check. An explicit cap requires fixed backend quotes for
 * every request; catalog rates and usage estimates cannot establish a total.
 * This does not reserve a price or enforce a maximum debit on the server.
 */
import type { ModelDefinition, OptionsResult, TypedModelId } from '@picsart/ai-sdk';
import { AuthError } from '#infra/errors/auth.ts';
import { NetworkError } from '#infra/errors/network.ts';
import { UsageError } from '#infra/errors/usage.ts';
import { getAiClient } from '#services/client.ts';

type QuoteFn = (model: TypedModelId, p: Record<string, unknown>) => Promise<OptionsResult | null>;

/** Login and connection failures are actionable — keep their own message and exit code. */
function rethrowActionable(err: unknown): void {
  if (err instanceof AuthError || err instanceof NetworkError) throw err;
}

/**
 * Build the SDK client once, up front. `getAiClient()` caches only after it
 * resolves, so parallel callers would each start their own auth (and login) flow.
 */
async function quoteFn(): Promise<QuoteFn | null> {
  try {
    const ai = await getAiClient();
    return ai.options.bind(ai) as QuoteFn;
  } catch (err) {
    rethrowActionable(err);
    return null;
  }
}

async function fixedCost(options: QuoteFn, modelId: string, params: Record<string, unknown>): Promise<number | null> {
  try {
    const quote = await options(modelId as TypedModelId, params);
    if (!quote || quote.estimated === true || !Number.isFinite(quote.credits) || quote.credits < 0) return null;
    return quote.credits;
  } catch (err) {
    rethrowActionable(err);
    return null;
  }
}

/** A nonnegative decimal held exactly: value = digits / 10^scale. */
interface Decimal {
  digits: bigint;
  scale: number;
}

/** Exact decimal value of a finite nonnegative number's shortest representation (handles `4e-7`). */
function toDecimal(n: number): Decimal {
  const [mantissa, exp = '0'] = n.toString().toLowerCase().split('e');
  const [int, frac = ''] = mantissa.split('.');
  const scale = frac.length - Number(exp);
  const digits = BigInt(int + frac);
  return scale >= 0 ? { digits, scale } : { digits: digits * 10n ** BigInt(-scale), scale: 0 };
}

function rescale(d: Decimal, scale: number): bigint {
  return d.digits * 10n ** BigInt(scale - d.scale);
}

function formatDecimal({ digits, scale }: Decimal): string {
  if (scale === 0) return digits.toString();
  const s = digits.toString().padStart(scale + 1, '0');
  const frac = s.slice(-scale).replace(/0+$/, '');
  return frac ? `${s.slice(0, -scale)}.${frac}` : s.slice(0, -scale);
}

/**
 * Credits may be fractional. Sum and compare in exact decimal arithmetic —
 * binary floats make 0.1 + 2.7 + 0.2 exceed 3, and fixed-scale rounding can
 * hide tiny amounts over the cap.
 */
function exceedsCap(costs: number[], maxCost: number): { over: boolean; total: string } {
  const parts = costs.map(toDecimal);
  const cap = toDecimal(maxCost);
  const scale = Math.max(cap.scale, ...parts.map((p) => p.scale));
  const sum = parts.reduce((acc, p) => acc + rescale(p, scale), 0n);
  return { over: sum > rescale(cap, scale), total: formatDecimal({ digits: sum, scale }) };
}

function validateLimit(maxCost: number): void {
  if (!Number.isFinite(maxCost) || maxCost < 0) {
    throw new UsageError('--max-cost must be a finite nonnegative number of credits.');
  }
}

function unavailable(modelNames: string): UsageError {
  return new UsageError(
    `Cannot enforce --max-cost: a fixed credit quote is unavailable for ${modelNames}. Nothing was submitted. ` +
      'Retry when pricing is available or choose a model with fixed pricing.',
  );
}

/** Reject unknown, usage-estimated, invalid or over-limit quotes before execution. */
export async function enforceMaxCost(
  model: ModelDefinition,
  params: Record<string, unknown>,
  maxCost: number,
): Promise<void> {
  validateLimit(maxCost);
  const options = await quoteFn();
  const cost = options ? await fixedCost(options, model.id, params) : null;
  if (cost == null) throw unavailable(model.name);
  if (cost > maxCost) {
    throw new UsageError(
      `Cost ${cost} credits exceeds --max-cost ${maxCost} for ${model.name}. ` +
        'Raise --max-cost or adjust params (resolution/duration/count) to proceed.',
    );
  }
}

/** Every comparison request must have a fixed quote; never compare a partial sum. */
export async function enforceMaxCostForModels(
  models: ModelDefinition[],
  params: Record<string, unknown>,
  maxCost: number,
): Promise<void> {
  validateLimit(maxCost);
  const options = await quoteFn();
  const costs = options ? await Promise.all(models.map((model) => fixedCost(options, model.id, params))) : [];
  const missing = models.filter((_, index) => costs[index] == null);
  if (missing.length) throw unavailable(missing.map((model) => model.name).join(', '));
  const { over, total } = exceedsCap(costs as number[], maxCost);
  if (over) {
    throw new UsageError(
      `Total cost ${total} credits across ${models.length} models exceeds --max-cost ${maxCost}. ` +
        'Raise --max-cost or compare fewer models.',
    );
  }
}
