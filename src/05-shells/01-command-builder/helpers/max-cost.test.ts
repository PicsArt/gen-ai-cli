import type { ModelDefinition } from '@picsart/ai-sdk';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const options = vi.hoisted(() => vi.fn());
const getAiClient = vi.hoisted(() => vi.fn());
vi.mock('#services/client.ts', () => ({ getAiClient }));

import { AuthError } from '#infra/errors/auth.ts';
import { NetworkError } from '#infra/errors/network.ts';
import { enforceMaxCost, enforceMaxCostForModels } from './max-cost.ts';

const first = { id: 'first', name: 'First' } as ModelDefinition;
const second = { id: 'second', name: 'Second' } as ModelDefinition;

beforeEach(() => {
  options.mockReset();
  getAiClient.mockReset().mockResolvedValue({ options });
});

describe('--max-cost fixed-quote guard', () => {
  it('passes the complete request to options and accepts a fixed total at the limit', async () => {
    options.mockResolvedValue({ credits: 8, estimated: false, unit: 'megapixel', usageAmount: 4, price: 2 });
    const params = { prompt: 'image', width: 2000, height: 2000, count: 2 };
    await enforceMaxCost(first, params, 8);
    expect(options).toHaveBeenCalledWith('first', params);
  });

  it('accepts legacy fixed quotes without estimated metadata and zero-cost quotes', async () => {
    options.mockResolvedValue({ credits: 0 });
    await expect(enforceMaxCost(first, {}, 0)).resolves.toBeUndefined();
  });

  it('rejects totals above the limit without scaling the quoted total a second time', async () => {
    options.mockResolvedValue({ credits: 8, estimated: false, unit: 'second', usageAmount: 4, price: 2 });
    await expect(enforceMaxCost(first, { duration: 4, count: 2 }, 7)).rejects.toThrow('Cost 8 credits exceeds');
  });

  it.each([
    null,
    { credits: null },
    { credits: Number.NaN },
    { credits: Number.POSITIVE_INFINITY },
    { credits: -1 },
    { credits: '2' },
  ])('rejects missing or invalid quote %j', async (quote) => {
    options.mockResolvedValue(quote);
    await expect(enforceMaxCost(first, {}, 100)).rejects.toThrow('fixed credit quote is unavailable');
  });

  it.each([
    'token',
    'megapixel',
    'second',
    'minute',
    'character',
  ])('rejects estimated %s prices even below the limit', async (unit) => {
    options.mockResolvedValue({ credits: 1, estimated: true, unit, price: 1, usageAmount: 1 });
    await expect(enforceMaxCost(first, {}, 100)).rejects.toThrow('Nothing was submitted');
  });

  it('fails closed on client and options failures', async () => {
    getAiClient.mockRejectedValueOnce(new Error('client unavailable'));
    await expect(enforceMaxCost(first, {}, 100)).rejects.toThrow('Cannot enforce --max-cost');
    options.mockRejectedValueOnce(new Error('offline'));
    await expect(enforceMaxCost(first, {}, 100)).rejects.toThrow('Cannot enforce --max-cost');
  });

  it('surfaces NetworkError (exit 4) instead of reporting a usage error', async () => {
    getAiClient.mockRejectedValueOnce(new NetworkError('could not refresh the access token'));
    await expect(enforceMaxCost(first, {}, 100)).rejects.toBeInstanceOf(NetworkError);
    options.mockRejectedValueOnce(new NetworkError('offline'));
    await expect(enforceMaxCost(first, {}, 100)).rejects.toBeInstanceOf(NetworkError);
  });

  it('surfaces AuthError so the user sees the login prompt', async () => {
    getAiClient.mockRejectedValueOnce(new AuthError('Run "gen-ai login"'));
    await expect(enforceMaxCost(first, {}, 100)).rejects.toBeInstanceOf(AuthError);
    expect(options).not.toHaveBeenCalled();
  });

  it.each([
    -1,
    Number.NaN,
    Number.POSITIVE_INFINITY,
  ])('rejects an invalid limit %s before requesting a quote', async (limit) => {
    await expect(enforceMaxCost(first, {}, limit)).rejects.toThrow('finite nonnegative');
    expect(getAiClient).not.toHaveBeenCalled();
  });
});

describe('--max-cost comparison guard', () => {
  it('rejects a partial total instead of ignoring an unknown model', async () => {
    options.mockResolvedValueOnce({ credits: 3 }).mockResolvedValueOnce(null);
    await expect(enforceMaxCostForModels([first, second], {}, 5)).rejects.toThrow('unavailable for Second');
  });

  it('rejects a numeric estimate in an otherwise fixed comparison', async () => {
    options.mockResolvedValueOnce({ credits: 3 }).mockResolvedValueOnce({ credits: 1, estimated: true });
    await expect(enforceMaxCostForModels([first, second], {}, 5)).rejects.toThrow('unavailable for Second');
  });

  it('rejects when no model has a quote', async () => {
    options.mockResolvedValue(null);
    await expect(enforceMaxCostForModels([first, second], {}, 5)).rejects.toThrow('First, Second');
  });

  it('checks the complete sum, including fractional credit prices', async () => {
    options.mockResolvedValueOnce({ credits: 2.5 }).mockResolvedValueOnce({ credits: 3 });
    await expect(enforceMaxCostForModels([first, second], {}, 5)).rejects.toThrow('Total cost 5.5 credits');
    options.mockResolvedValueOnce({ credits: 2.5 }).mockResolvedValueOnce({ credits: 3 });
    await expect(enforceMaxCostForModels([first, second], {}, 5.5)).resolves.toBeUndefined();
  });

  it('sums fractional quotes exactly, so a total equal to the cap passes', async () => {
    const third = { id: 'third', name: 'Third' } as ModelDefinition;
    options
      .mockResolvedValueOnce({ credits: 0.1 })
      .mockResolvedValueOnce({ credits: 2.7 })
      .mockResolvedValueOnce({ credits: 0.2 });
    await expect(enforceMaxCostForModels([first, second, third], {}, 3)).resolves.toBeUndefined();
  });

  it.each([
    [[1, 0.0000004], 1, true],
    [[0.9999995, 0.0000005], 1, false],
    [[1e-7, 1e-7], 2e-7, false],
    [[1e-7, 1e-7, 1e-7], 2e-7, true],
    [[1234.5, 0.25], 1234.75, false],
  ])('compares %j against cap %d exactly (over=%s)', async (quotes, cap, over) => {
    const models = quotes.map((_, i) => ({ id: `m${i}`, name: `M${i}` }) as ModelDefinition);
    for (const credits of quotes) options.mockResolvedValueOnce({ credits });
    const run = enforceMaxCostForModels(models, {}, cap);
    await (over ? expect(run).rejects.toThrow('exceeds --max-cost') : expect(run).resolves.toBeUndefined());
  });

  it('builds the SDK client once for all models (no parallel login flows)', async () => {
    options.mockResolvedValue({ credits: 1 });
    await enforceMaxCostForModels([first, second, { id: 'third', name: 'Third' } as ModelDefinition], {}, 5);
    expect(getAiClient).toHaveBeenCalledTimes(1);
    expect(options).toHaveBeenCalledTimes(3);
  });

  it('reports every model unavailable when the client cannot be built', async () => {
    getAiClient.mockRejectedValueOnce(new Error('client unavailable'));
    await expect(enforceMaxCostForModels([first, second], {}, 5)).rejects.toThrow('unavailable for First, Second');
    expect(options).not.toHaveBeenCalled();
  });
});
