/**
 * Spec for the compare command's pure helpers (model parsing + resolution).
 * Command-level cost gating is covered in compare-cost.test.ts with external I/O mocked.
 */

import { describe, expect, it } from 'vitest';
import { UsageError } from '#infra/errors/usage.ts';
import { allModels } from '#services/sdk-catalog.ts';
import { parseCompareModels, resolveCompareModels } from './compare.ts';

describe('parseCompareModels', () => {
  it('splits comma-separated values', () => {
    expect(parseCompareModels(['a,b,c'])).toEqual(['a', 'b', 'c']);
  });

  it('flattens repeated -m flags', () => {
    expect(parseCompareModels(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('mixes comma + repeat, trims, and de-dupes', () => {
    expect(parseCompareModels([' a , b ', 'b', 'c'])).toEqual(['a', 'b', 'c']);
  });

  it('returns [] for undefined / empty', () => {
    expect(parseCompareModels(undefined)).toEqual([]);
    expect(parseCompareModels([''])).toEqual([]);
  });
});

describe('resolveCompareModels', () => {
  it('resolves real model ids to definitions', () => {
    const realId = allModels().find((m) => !m.deprecated)!.id;
    const resolved = resolveCompareModels([realId]);
    expect(resolved[0].id).toBe(realId);
  });

  it('throws a UsageError on the first unknown id', () => {
    const realId = allModels().find((m) => !m.deprecated)!.id;
    expect(() => resolveCompareModels([realId, 'totally-fake-zzz'])).toThrow(UsageError);
  });
});
