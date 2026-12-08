import * as fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FlowSpec } from '#flows';
import type { CliDeps } from '#root/deps.ts';

const dispatch = vi.hoisted(() => vi.fn());
const chooseMode = vi.hoisted(() => vi.fn());
vi.mock('node:fs', async () => ({ ...(await vi.importActual<typeof fs>('node:fs')) }));
vi.mock('@oclif/core', () => ({ run: dispatch }));
vi.mock('#pipeline/02-resolve/types.ts', () => ({ resolveModelFromFlag: () => ({ id: 'flux-2-pro' }) }));
vi.mock('#pipeline/01-wizard-runner/nav.ts', () => ({ selectWithNav: chooseMode }));
vi.mock('#pipeline/01-wizard-runner/prompts/prompt-params.ts', () => ({ isInteractive: () => true }));
vi.mock('#infra/ui-core/output.ts', () => ({ getOutput: () => ({ info: vi.fn() }) }));

// Exercise the real dispatcher, directory planner, and file collection together.
import { CANCEL } from '#pipeline/01-wizard-runner/wizard-state.ts';
import { handleInputDir } from './input-dir-preflight.ts';

const flow = { id: 'generate' } as FlowSpec;
const deps = { flags: { noInput: false } } as CliDeps;
let directory: string;
let writeManifest: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  vi.clearAllMocks();
  directory = fs.mkdtempSync(path.join(os.tmpdir(), 'input-dir-cap-'));
  fs.writeFileSync(path.join(directory, 'a.png'), 'image fixture');
  writeManifest = vi.spyOn(fs, 'writeFileSync');
  dispatch.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(directory, { recursive: true, force: true });
});

describe('directory maximum-cost dispatch safety', () => {
  it.each([0, 50])('rejects explicit batch with cap %s before creating or dispatching jobs', async (cap) => {
    await expect(
      handleInputDir(flow, { 'input-dir': directory, model: 'flux-2-pro', batch: true, 'max-cost': cap }, deps),
    ).rejects.toThrow('--max-cost is not supported for directory batches. Nothing was submitted.');
    expect(writeManifest).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('also rejects a capped batch selected interactively', async () => {
    chooseMode.mockResolvedValue('batch');
    await expect(
      handleInputDir(flow, { 'input-dir': directory, model: 'flux-2-pro', 'max-cost': 0 }, deps),
    ).rejects.toThrow('--max-cost is not supported for directory batches');
    expect(chooseMode).toHaveBeenCalledOnce();
    expect(writeManifest).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('rejects capped batch dry-runs instead of producing an uncapped plan', async () => {
    await expect(
      handleInputDir(
        flow,
        { 'input-dir': directory, model: 'flux-2-pro', batch: true, 'dry-run': true, 'max-cost': 0 },
        deps,
      ),
    ).rejects.toThrow('--max-cost is not supported for directory batches');
    expect(writeManifest).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it('allows cancellation without dispatching or reporting an unsupported batch', async () => {
    chooseMode.mockResolvedValue(CANCEL);
    await handleInputDir(flow, { 'input-dir': directory, model: 'flux-2-pro', 'max-cost': 0 }, deps);
    expect(writeManifest).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it.each([0, 50])('preserves cap %s when redispatching multi-input mode', async (cap) => {
    await handleInputDir(flow, { 'input-dir': directory, model: 'flux-2-pro', multi: true, 'max-cost': cap }, deps);
    expect(dispatch).toHaveBeenCalledExactlyOnceWith([
      'generate',
      '--model',
      'flux-2-pro',
      '--image',
      path.join(directory, 'a.png'),
      '--max-cost',
      String(cap),
    ]);
    expect(writeManifest).not.toHaveBeenCalled();
  });

  it('still dispatches uncapped batches and removes their temporary manifest', async () => {
    await handleInputDir(flow, { 'input-dir': directory, model: 'flux-2-pro', batch: true }, deps);
    expect(dispatch).toHaveBeenCalledOnce();
    const [command, manifest] = dispatch.mock.calls[0][0];
    expect(command).toBe('batch:run');
    expect(writeManifest).toHaveBeenCalledOnce();
    expect(fs.existsSync(manifest)).toBe(false);
  });
});
