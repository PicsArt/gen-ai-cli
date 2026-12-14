/**
 * npm-mode self-update — platform-correct npm invocation and hints.
 *
 * Regression: execFileSync('npm', ...) cannot spawn the npm.cmd shim on
 * Windows without a shell, so every npm call failed with ENOENT and users
 * were told "Permission denied. Try: sudo npm install" — wrong diagnosis
 * AND a sudo suggestion on Windows.
 *
 * Isolated in its own file because it mocks node:child_process wholesale.
 */
import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const execFileSyncMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());

vi.mock('node:child_process', () => ({
  execFileSync: execFileSyncMock,
  spawn: spawnMock,
}));

import { performUpdate } from './self-update.ts';

const originalPlatform = process.platform;
let originalFetch: typeof fetch;
let originalOclifRoot: string | undefined;

function setPlatform(platform: string): void {
  Object.defineProperty(process, 'platform', { value: platform, configurable: true });
}

beforeEach(() => {
  originalFetch = globalThis.fetch;
  originalOclifRoot = process.env.GEN_AI_OCLIF_ROOT;
  delete process.env.GEN_AI_OCLIF_ROOT; // force npm install mode under Node
  // npm registry says a newer version exists
  globalThis.fetch = vi.fn(
    async () =>
      new Response(JSON.stringify({ version: '99.0.0' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
  ) as unknown as typeof fetch;
  execFileSyncMock.mockReset();
  spawnMock.mockReset();
});

afterEach(() => {
  setPlatform(originalPlatform);
  globalThis.fetch = originalFetch;
  if (originalOclifRoot !== undefined) process.env.GEN_AI_OCLIF_ROOT = originalOclifRoot;
  else delete process.env.GEN_AI_OCLIF_ROOT;
});

describe('performUpdate — npm mode, platform-correct npm invocation', () => {
  it('passes shell: true to execFileSync on Windows (npm is a .cmd shim)', async () => {
    setPlatform('win32');
    execFileSyncMock.mockImplementation(() => {
      throw new Error('EACCES');
    });
    await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(execFileSyncMock).toHaveBeenCalled();
    const [cmd, , opts] = execFileSyncMock.mock.calls[0];
    expect(cmd).toBe('npm');
    expect((opts as { shell?: boolean }).shell).toBe(true);
  });

  it('does not use a shell on POSIX platforms', async () => {
    setPlatform('linux');
    execFileSyncMock.mockImplementation(() => {
      throw new Error('EACCES');
    });
    await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    const [, , opts] = execFileSyncMock.mock.calls[0];
    expect((opts as { shell?: boolean }).shell).toBe(false);
  });

  it('suggests an elevated prompt (not sudo) on Windows when writing fails', async () => {
    setPlatform('win32');
    execFileSyncMock.mockImplementation(() => {
      throw new Error('EACCES');
    });
    const result = await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(result.updated).toBe(false);
    expect(result.message).toMatch(/administrator/i);
    expect(result.message).not.toMatch(/sudo/);
  });

  it('suggests sudo on POSIX when writing fails', async () => {
    setPlatform('darwin');
    execFileSyncMock.mockImplementation(() => {
      throw new Error('EACCES');
    });
    const result = await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(result.updated).toBe(false);
    expect(result.message).toMatch(/sudo npm install/);
  });

  /**
   * The read-only npm calls succeed; `npm install` (spawned) writes the given
   * stderr chunks and exits with the given code.
   */
  function installExits(code: number, stderrChunks: string[]): void {
    execFileSyncMock.mockImplementation(() => process.cwd());
    spawnMock.mockImplementation(() => {
      const child = Object.assign(new EventEmitter(), { stderr: new EventEmitter(), kill: vi.fn() });
      setImmediate(() => {
        for (const chunk of stderrChunks) child.stderr.emit('data', Buffer.from(chunk));
        child.emit('close', code);
      });
      return child;
    });
  }

  function failInstallWith(stderr: string): void {
    installExits(1, [stderr]);
  }

  it('explains a registry auth failure instead of suggesting sudo', async () => {
    setPlatform('darwin');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    failInstallWith(
      'npm error code E401\nnpm error Unable to authenticate, your authentication token seems to be invalid.',
    );
    const result = await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(result.updated).toBe(false);
    expect(result.message).toMatch(/could not authenticate/);
    expect(result.message).toMatch(/--@picsart:registry=https:\/\/registry\.npmjs\.org\//);
    expect(result.message).not.toMatch(/sudo/);
    // npm's own output is still shown to the user
    expect(write.mock.calls.join('')).toContain('E401');
    write.mockRestore();
  });

  it('still suggests sudo when npm install fails on permissions', async () => {
    setPlatform('darwin');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    failInstallWith('npm error code EACCES\nnpm error syscall mkdir');
    const result = await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(result.message).toMatch(/sudo npm install/);
    write.mockRestore();
  });

  it('points at the npm output for any other install failure', async () => {
    setPlatform('darwin');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    failInstallWith('npm error code ETARGET');
    const result = await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(result.message).toMatch(/See the npm output above/);
    expect(result.message).not.toMatch(/sudo/);
    write.mockRestore();
  });

  // Regression: stderr used to be captured and replayed only on failure, so
  // npm's warnings vanished on a successful update, and a sync call's 1 MiB
  // buffer limit could abort a valid install with ENOBUFS.
  it('streams npm stderr on a successful install, however large', async () => {
    setPlatform('darwin');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    const big = 'x'.repeat(2 * 1024 * 1024);
    installExits(0, ['npm warn deprecated something\n', big]);
    const result = await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    expect(result.updated).toBe(true);
    expect(write.mock.calls.join('')).toContain('npm warn deprecated');
    expect(write.mock.calls.length).toBe(2);
    write.mockRestore();
  });

  it('runs npm install through a shell on Windows', async () => {
    setPlatform('win32');
    const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    installExits(0, []);
    await performUpdate({ currentVersion: '1.0.0', fromSource: false });
    const [cmd, args, opts] = spawnMock.mock.calls[0];
    expect(cmd).toBe('npm');
    expect(args).toEqual(['install', '-g', '@picsart/gen-ai@latest']);
    expect((opts as { shell?: boolean }).shell).toBe(true);
    write.mockRestore();
  });

  // Regression: the timeout killed only the direct child and then waited for
  // `close`. On Windows that child is cmd.exe; npm kept the stderr pipe open,
  // so `gen-ai update` could block far past the deadline.
  describe('install timeout', () => {
    /** `npm install` never exits and never closes its stderr. */
    function installHangs(): { kill: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> } {
      const kill = vi.fn();
      const destroy = vi.fn();
      execFileSyncMock.mockImplementation(() => process.cwd());
      spawnMock.mockImplementation((cmd: string) => {
        if (cmd.endsWith('taskkill.exe')) return { unref: vi.fn() };
        return Object.assign(new EventEmitter(), {
          pid: 4242,
          stderr: Object.assign(new EventEmitter(), { destroy }),
          kill,
        });
      });
      return { kill, destroy };
    }

    afterEach(() => {
      vi.useRealTimers();
    });

    it('gives up at the deadline without waiting for the process to close', async () => {
      setPlatform('darwin');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { kill, destroy } = installHangs();
      const pending = performUpdate({ currentVersion: '1.0.0', fromSource: false });
      await vi.advanceTimersByTimeAsync(120_000);
      const result = await pending;
      expect(result.updated).toBe(false);
      expect(result.message).toMatch(/timed out/);
      expect(kill).toHaveBeenCalled();
      expect(destroy).toHaveBeenCalled();
    });

    it('kills the whole process tree on Windows', async () => {
      setPlatform('win32');
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
      const { kill } = installHangs();
      vi.stubEnv('SystemRoot', 'C:\\Windows');
      const pending = performUpdate({ currentVersion: '1.0.0', fromSource: false });
      await vi.advanceTimersByTimeAsync(120_000);
      await pending;
      vi.unstubAllEnvs();
      const taskkill = spawnMock.mock.calls.find(([cmd]) => String(cmd).endsWith('taskkill.exe'));
      // The system copy by absolute path, never a bare name resolved via cwd.
      expect(taskkill?.[0]).toBe('C:\\Windows\\System32\\taskkill.exe');
      expect(taskkill?.[1]).toEqual(['/pid', '4242', '/T', '/F']);
      expect(kill).not.toHaveBeenCalled();
    });
  });
});
