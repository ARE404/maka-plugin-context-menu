import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OWNER_METADATA_FILENAME } from '../src/contract.ts';
import { createContextMenuService, runCommandBounded, type HostContext } from '../src/host.ts';

function createRealSubprocessContext(): HostContext {
  let nextId = 1;
  type Ev = { kind: 'stdout' | 'stderr' | 'exit'; data?: string; binary?: boolean; code?: number | null; success?: boolean };
  const procs = new Map<
    number,
    {
      child: ReturnType<typeof spawn>;
      queue: Ev[];
      waiters: Array<(ev: Ev) => void>;
      closed: boolean;
    }
  >();

  function push(id: number, ev: Ev) {
    const p = procs.get(id);
    if (!p) return;
    const waiter = p.waiters.shift();
    if (waiter) waiter(ev);
    else p.queue.push(ev);
  }

  return {
    async invoke(req) {
      const op = req.operation;
      if (op === 'processSpawn') {
        const command = String(req.command);
        const args = Array.isArray(req.args) ? (req.args as string[]) : [];
        const env =
          req.env && typeof req.env === 'object'
            ? { ...process.env, ...(req.env as Record<string, string>) }
            : process.env;
        const child = spawn(command, args, { env, stdio: ['pipe', 'pipe', 'pipe'] });
        const processId = nextId++;
        procs.set(processId, { child, queue: [], waiters: [], closed: false });
        child.stdout?.on('data', (buf: Buffer) => {
          push(processId, { kind: 'stdout', data: buf.toString('utf8'), binary: false });
        });
        child.stderr?.on('data', (buf: Buffer) => {
          push(processId, { kind: 'stderr', data: buf.toString('utf8'), binary: false });
        });
        child.on('error', (err) => {
          push(processId, { kind: 'stderr', data: err.message, binary: false });
          push(processId, { kind: 'exit', code: null, success: false });
        });
        child.on('close', (code) => {
          push(processId, { kind: 'exit', code, success: code === 0 });
        });
        return { processId, pid: child.pid ?? null };
      }
      if (op === 'processWrite') {
        const p = procs.get(Number(req.processId));
        if (!p || !p.child.stdin) return null;
        if (typeof req.data === 'string' && req.data.length > 0) {
          await new Promise<void>((resolve, reject) => {
            p.child.stdin!.write(req.data as string, 'utf8', (err) => (err ? reject(err) : resolve()));
          });
        }
        if (req.close) {
          await new Promise<void>((resolve) => {
            p.child.stdin!.end(() => resolve());
          });
        }
        return null;
      }
      if (op === 'processRead') {
        const p = procs.get(Number(req.processId));
        if (!p) return { kind: 'exit', code: null, success: false };
        if (p.queue.length > 0) return p.queue.shift()!;
        return new Promise<Ev>((resolve) => {
          p.waiters.push(resolve);
        });
      }
      if (op === 'processKill') {
        const id = Number(req.processId);
        const p = procs.get(id);
        if (p) {
          p.child.kill('SIGKILL');
          procs.delete(id);
          while (p.waiters.length > 0) {
            p.waiters.shift()!({ kind: 'exit', code: null, success: false });
          }
        }
        return null;
      }
      throw new Error(`Unexpected op: ${String(op)}`);
    },
  };
}

test('runCommandBounded enforces timeout and kills hanging process', async () => {
  if (process.platform === 'win32') return;
  const ctx = createRealSubprocessContext();
  await assert.rejects(
    () =>
      runCommandBounded(ctx, {
        command: '/bin/sleep',
        args: ['5'],
        timeoutMs: 80,
      }),
    /timed out/,
  );
});

test('macOS host service full lifecycle: list, create, update, remove, symlink & spoof protection, caller/mutation guards', async () => {
  if (process.platform !== 'darwin') return;

  const servicesDir = mkdtempSync(join(tmpdir(), 'maka-ctx-services-'));
  const outsideDir = mkdtempSync(join(tmpdir(), 'maka-ctx-outside-'));
  try {
    const ctx = createRealSubprocessContext();
    const service = createContextMenuService({
      platformOverride: 'macos',
      macosServicesDirOverride: servicesDir,
      skipMacosFlush: true,
    });
    const userObs = { source: { kind: 'native' }, operation: { id: 'op-1' } };

    // 1. Caller & mutation enforcement
    await assert.rejects(
      () => service.list({}, { source: { kind: 'agent' } }, ctx),
      /context_menu_user_action_required/,
    );
    await assert.rejects(
      () => service.sync({ items: [] }, { source: { kind: 'native' }, operation: null }, ctx),
      /context_menu_mutation_required/,
    );
    await assert.rejects(
      () => service.remove({ id: 'test' }, { source: { kind: 'background' }, operation: { id: 'op' } }, ctx),
      /context_menu_user_action_required/,
    );

    // 2. Seed a third-party workflow and a stale staging folder
    const thirdParty = join(servicesDir, 'User Custom Action.workflow');
    mkdirSync(join(thirdParty, 'Contents'), { recursive: true });
    writeFileSync(join(thirdParty, 'Contents', 'Info.plist'), '<plist/>');

    const staleStage = join(servicesDir, '.maka-ctx-stage-leftover');
    mkdirSync(staleStage, { recursive: true });

    // 3. Create managed Quick Actions via sync
    const sync1 = await service.sync(
      {
        items: [
          {
            id: 'new-md',
            name: 'New <Markdown> & Note',
            enabled: true,
            scope: 'folders',
            actionKind: 'new_file',
            defaultName: 'Untitled',
            extension: '.md',
            template: '# Hello\n',
          },
          {
            id: 'copy-path',
            name: 'Copy Path',
            enabled: true,
            scope: 'all',
            actionKind: 'copy_path',
          },
        ],
      },
      userObs,
      ctx,
    );
    assert.equal(sync1.syncedCount, 2);
    assert.equal(sync1.removedCount, 0);
    assert.deepEqual(sync1.managedIds, ['new-md', 'copy-path']);
    assert.equal(existsSync(staleStage), false, 'stale staging directory must be cleaned');

    // 4. List reads back managed and external separately
    const listed1 = await service.list({}, userObs, ctx);
    assert.equal(listed1.supported, true);
    assert.equal(listed1.platform, 'macos');
    assert.deepEqual(
      listed1.managed.map((m) => m.id),
      ['new-md', 'copy-path'],
    );
    assert.ok(listed1.external.some((e) => e.name === 'User Custom Action'));
    assert.ok(!listed1.external.some((e) => e.name.startsWith('Maka-')));

    // 5. Update an existing managed item atomically
    const sync2 = await service.sync(
      {
        items: [
          {
            id: 'new-md',
            name: 'New Markdown Updated',
            enabled: true,
            scope: 'folders',
            actionKind: 'new_file',
            defaultName: 'Draft',
            extension: '.md',
            template: '# Updated\n',
          },
          {
            id: 'copy-path',
            name: 'Copy Path',
            enabled: false,
            scope: 'all',
            actionKind: 'copy_path',
          },
        ],
      },
      userObs,
      ctx,
    );
    assert.equal(sync2.syncedCount, 1);
    assert.equal(sync2.removedCount, 1);
    assert.equal(existsSync(join(servicesDir, 'Maka-copy-path.workflow')), false);
    const updatedInfo = readFileSync(
      join(servicesDir, 'Maka-new-md.workflow', 'Contents', 'Info.plist'),
      'utf8',
    );
    assert.ok(updatedInfo.includes('New Markdown Updated'));

    // 6. Renamed copy retaining marker + symlinked Contents/Resources must NOT be treated as Maka-owned
    const markerSrc = join(
      servicesDir,
      'Maka-new-md.workflow',
      'Contents',
      'Resources',
      OWNER_METADATA_FILENAME,
    );
    const renamedCopy = join(servicesDir, 'My Edited Copy.workflow');
    mkdirSync(join(renamedCopy, 'Contents', 'Resources'), { recursive: true });
    copyFileSync(markerSrc, join(renamedCopy, 'Contents', 'Resources', OWNER_METADATA_FILENAME));

    copyFileSync(markerSrc, join(outsideDir, OWNER_METADATA_FILENAME));
    const crafted = join(servicesDir, 'Maka-crafted.workflow');
    mkdirSync(join(crafted, 'Contents'), { recursive: true });
    symlinkSync(outsideDir, join(crafted, 'Contents', 'Resources'));

    // Refuses to remove crafted symlink bundle or unowned Maka-spoof bundle!
    await assert.rejects(
      () => service.remove({ id: 'crafted' }, userObs, ctx),
      /Refusing to remove non-Maka workflow/,
    );
    assert.equal(existsSync(crafted), true);

    const spoof = join(servicesDir, 'Maka-spoof.workflow');
    mkdirSync(join(spoof, 'Contents'), { recursive: true });
    await assert.rejects(
      () => service.remove({ id: 'spoof' }, userObs, ctx),
      /Refusing to remove non-Maka workflow/,
    );
    await assert.rejects(
      () =>
        service.sync(
          { items: [{ id: 'spoof', name: 'Spoof', enabled: true, scope: 'all', actionKind: 'copy_path' }] },
          userObs,
          ctx,
        ),
      /Refusing to overwrite non-Maka workflow/,
    );
    assert.equal(existsSync(spoof), true);
    assert.equal(existsSync(join(servicesDir, 'Maka-new-md.workflow')), true, 'existing workflow preserved on pre-flight refusal');

    // 7. Targeted remove deletes ONLY verified Maka-owned bundle
    const removed = await service.remove({ id: 'new-md' }, userObs, ctx);
    assert.equal(removed.removed, true);
    assert.equal(existsSync(join(servicesDir, 'Maka-new-md.workflow')), false);
    assert.equal(existsSync(thirdParty), true);
    assert.equal(existsSync(renamedCopy), true);

    // 8. Removing a non-existent managed ID returns removed: false cleanly
    const removedAgain = await service.remove({ id: 'new-md' }, userObs, ctx);
    assert.equal(removedAgain.removed, false);
  } finally {
    rmSync(servicesDir, { recursive: true, force: true });
    rmSync(outsideDir, { recursive: true, force: true });
  }
});
