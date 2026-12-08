import { beforeEach, describe, expect, it, vi } from 'vitest';
import { allModels } from '#services/sdk-catalog.ts';

const options = vi.hoisted(() => vi.fn());
const runBatch = vi.hoisted(() => vi.fn());
const download = vi.hoisted(() => vi.fn());
vi.mock('#services/client.ts', () => ({ getAiClient: async () => ({ options }) }));
vi.mock('#shells/02-commands/batch/helpers.ts', () => ({
  runBatchWithAuth: runBatch,
  downloadResults: download,
}));

// Keep the command and cost guard real; mock parsed flags and external I/O only.
import Compare from './compare.ts';

const models = allModels()
  .filter((model) => !model.deprecated)
  .slice(0, 2);
const prompt = 'A fox in the woods';
function command(cap: number | undefined) {
  const out = { json: vi.fn() };
  const context = {
    parse: vi.fn().mockResolvedValue({
      flags: { model: models.map((model) => model.id), prompt, concurrency: 2, download: './results', 'max-cost': cap },
    }),
    isQuiet: true,
    isJsonMode: true,
    out,
  };
  return { run: () => Compare.prototype.run.call(context as unknown as Compare), out };
}

beforeEach(() => {
  vi.resetAllMocks();
  runBatch.mockResolvedValue({ jobs: [] });
  download.mockResolvedValue(undefined);
});

describe('compare command maximum-cost submission gate', () => {
  it.each([
    ['missing first quote', null, { credits: 1 }],
    ['missing second quote', { credits: 1 }, null],
    ['estimated first quote', { credits: 1, estimated: true }, { credits: 1 }],
    ['estimated second quote', { credits: 1 }, { credits: 1, estimated: true }],
  ])('does not submit with %s even when the known subtotal fits', async (_name, first, second) => {
    options.mockResolvedValueOnce(first).mockResolvedValueOnce(second);
    const comparison = command(5);
    await expect(comparison.run()).rejects.toThrow('Cannot enforce --max-cost');
    expect(options.mock.calls).toEqual(models.map((model) => [model.id, { prompt }]));
    expect(runBatch).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
    expect(comparison.out.json).not.toHaveBeenCalled();
  });

  it('does not submit when individually affordable quotes exceed the total cap', async () => {
    options.mockResolvedValue({ credits: 3, estimated: false });
    await expect(command(5).run()).rejects.toThrow('Total cost 6 credits across 2 models exceeds --max-cost 5');
    expect(options).toHaveBeenCalledTimes(2);
    expect(runBatch).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('does not submit when one pricing request fails', async () => {
    options.mockResolvedValueOnce({ credits: 1 }).mockRejectedValueOnce(new Error('pricing unavailable'));
    await expect(command(5).run()).rejects.toThrow('Cannot enforce --max-cost');
    expect(runBatch).not.toHaveBeenCalled();
    expect(download).not.toHaveBeenCalled();
  });

  it('waits for every quote before submitting an exact-total comparison once', async () => {
    let finishQuote!: (quote: { credits: number; estimated: boolean }) => void;
    let quoteStarted!: () => void;
    const started = new Promise<void>((resolve) => {
      quoteStarted = resolve;
    });
    const pending = new Promise<{ credits: number; estimated: boolean }>((resolve) => {
      finishQuote = resolve;
    });
    options.mockResolvedValueOnce({ credits: 2, estimated: false }).mockImplementationOnce(() => {
      quoteStarted();
      return pending;
    });
    const comparison = command(5);
    const running = comparison.run();
    await started;
    expect(runBatch).not.toHaveBeenCalled();
    finishQuote({ credits: 3, estimated: false });
    await running;
    expect(runBatch).toHaveBeenCalledExactlyOnceWith(
      { jobs: models.map((model) => ({ id: model.id, model: model.id, prompt })) },
      { concurrency: 2, output: '' },
      comparison.out,
    );
    expect(download).toHaveBeenCalledOnce();
    expect(comparison.out.json).toHaveBeenCalledExactlyOnceWith({ prompt, results: [] });
  });

  it('preserves uncapped submission without requesting quotes', async () => {
    const comparison = command(undefined);
    await comparison.run();
    expect(options).not.toHaveBeenCalled();
    expect(runBatch).toHaveBeenCalledOnce();
  });
});
