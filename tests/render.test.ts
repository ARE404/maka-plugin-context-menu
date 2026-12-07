import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { OWNER_ID } from '../src/contract.ts';
import { validateItems } from '../src/guard.ts';
import {
  deterministicUuid,
  disambiguatedDisplayNames,
  planWindowsRegistryOps,
  renderMacosDocumentWflow,
  renderMacosInfoPlist,
  renderMacosShellScript,
  renderWindowsCommand,
  renderWindowsPowershellScript,
  shellSingleQuote,
  windowsDoubleQuoteArg,
  windowsStaleKeysToRemove,
  xmlEscape,
} from '../src/render.ts';

test('shellSingleQuote neutralizes shell metacharacters under real /bin/sh', () => {
  const nasty = "it's $(touch pwned) `touch pwned2` $HOME \"quoted\" ; echo hi\nnext";
  const quoted = shellSingleQuote(nasty);
  assert.ok(quoted.startsWith("'"));
  assert.ok(quoted.endsWith("'"));

  if (process.platform !== 'win32') {
    const out = execFileSync('/bin/sh', ['-c', `printf '%s' ${quoted}`], { encoding: 'utf8' });
    assert.equal(out, nasty);
  }
});

test('macOS new_file shell script avoids clobbering existing files and dangling symlinks', () => {
  if (process.platform === 'win32') return;
  const dir = mkdtempSync(join(tmpdir(), 'maka-ctx-newfile-'));
  try {
    const script = renderMacosShellScript({
      kind: 'new_file',
      defaultName: 'Note',
      extension: '.md',
      template: "Hello 'world' $(id)",
    });
    // Create a dangling symlink at Note.md to verify [ -L ] + set -C avoids following it.
    symlinkSync(join(dir, 'outside-target.md'), join(dir, 'Note.md'));
    execFileSync('/bin/sh', ['-c', script, 'maka-test', dir]);
    assert.equal(readFileSync(join(dir, 'Note 1.md'), 'utf8'), "Hello 'world' $(id)");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('macOS Info.plist and document.wflow XML escaping, disambiguation, and plutil -lint', () => {
  const items = validateItems([
    {
      id: 'new-md',
      name: 'New <Markdown> & "Note"',
      enabled: true,
      scope: 'folders',
      actionKind: 'new_file',
      defaultName: 'Untitled',
      extension: '.md',
      template: '# <Title> & "Quote"\n',
    },
    {
      id: 'open-code',
      name: 'Open in Code',
      enabled: true,
      scope: 'all',
      actionKind: 'open_with',
      appPath: '/Applications/Visual Studio Code.app',
    },
    {
      id: 'dup-code',
      name: 'open in code',
      enabled: true,
      scope: 'files',
      actionKind: 'copy_path',
    },
  ]);

  const names = disambiguatedDisplayNames(items);
  assert.deepEqual(names, ['New <Markdown> & "Note"', 'Open in Code', 'open in code (2)']);

  assert.equal(xmlEscape('<a & "b" \'c\'>'), '&lt;a &amp; &quot;b&quot; &apos;c&apos;&gt;');
  assert.equal(deterministicUuid('action', 'new-md'), deterministicUuid('action', 'new-md'));
  assert.notEqual(deterministicUuid('action', 'new-md'), deterministicUuid('input', 'new-md'));

  const plist = renderMacosInfoPlist(items[0]!, names[0]!);
  assert.ok(plist.includes('org.apache.maka.context-menu.new-md'));
  assert.ok(plist.includes('New &lt;Markdown&gt; &amp; &quot;Note&quot;'));
  assert.ok(plist.includes('<string>public.folder</string>'));

  const script = renderMacosShellScript(items[0]!.action);
  const wflow = renderMacosDocumentWflow(items[0]!, script);
  assert.ok(wflow.includes('<key>COMMAND_STRING</key>'));
  assert.ok(wflow.includes('<integer>1</integer>'));
  assert.ok(wflow.includes('com.apple.Automator.fileSystemObject.folder'));

  if (process.platform === 'darwin') {
    const dir = mkdtempSync(join(tmpdir(), 'maka-ctx-plutil-'));
    try {
      const infoPath = join(dir, 'Info.plist');
      const wflowPath = join(dir, 'document.wflow');
      writeFileSync(infoPath, plist, 'utf8');
      writeFileSync(wflowPath, wflow, 'utf8');
      execFileSync('/usr/bin/plutil', ['-lint', '-s', infoPath]);
      execFileSync('/usr/bin/plutil', ['-lint', '-s', wflowPath]);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('Windows managed PowerShell scripts, -ExecutionPolicy Bypass -File -Target commands, and stale key filtering', () => {
  assert.equal(windowsDoubleQuoteArg('C:\\Program Files\\App\\'), '"C:\\Program Files\\App\\\\"');
  assert.equal(windowsDoubleQuoteArg('say "hi"'), '"say \\\"hi\\\""');

  const items = validateItems([
    {
      id: 'new-md',
      name: 'New Markdown',
      enabled: true,
      scope: 'folders',
      actionKind: 'new_file',
      defaultName: 'Note',
      extension: '.md',
      template: '“smart quotes” & $(whoami)',
    },
    {
      id: 'copy-it',
      name: 'Copy Path',
      enabled: true,
      scope: 'all',
      actionKind: 'copy_path',
    },
    {
      id: 'cmd-multiline',
      name: 'Bad Win Cmd',
      enabled: true,
      scope: 'files',
      actionKind: 'custom_command',
      command: 'echo a\necho b',
    },
  ]);

  const psNewFile = renderWindowsPowershellScript(items[0]!.action);
  assert.ok(psNewFile?.startsWith('# maka-context-menu-owner: org.apache.maka.context-menu\r\n'));
  assert.ok(psNewFile?.includes('FromBase64String'));
  assert.ok(psNewFile?.includes("if ($Target.EndsWith('\\.'))"));

  const psCopy = renderWindowsPowershellScript(items[1]!.action);
  assert.ok(psCopy?.includes('Set-Clipboard -Value $Target'));

  const cmdBg = renderWindowsCommand(
    items[0]!.action,
    true,
    'C:\\Users\\a404\\AppData\\Local\\Maka\\context-menu-scripts\\MakaCtx_new-md.ps1',
  );
  assert.ok(cmdBg.includes('-ExecutionPolicy Bypass'));
  assert.ok(cmdBg.includes('-WindowStyle Hidden'));
  assert.ok(cmdBg.includes('-File "C:\\Users\\a404\\AppData\\Local\\Maka\\context-menu-scripts\\MakaCtx_new-md.ps1"'));
  assert.ok(cmdBg.endsWith('-Target "%V\\."'));

  const cmdItem = renderWindowsCommand(
    items[1]!.action,
    false,
    'C:\\scripts\\MakaCtx_copy-it.ps1',
  );
  assert.ok(cmdItem.endsWith('-Target "%1"'));

  // Multiline custom_command is rejected on Windows
  assert.throws(() => renderWindowsCommand(items[2]!.action, false, null), /single-line/);

  // Registry ops + stale key isolation
  const scriptPaths = new Map([
    ['new-md', 'C:\\scripts\\MakaCtx_new-md.ps1'],
    ['copy-it', 'C:\\scripts\\MakaCtx_copy-it.ps1'],
  ]);
  const ops = planWindowsRegistryOps(items.slice(0, 2), scriptPaths);
  assert.equal(ops.length, 5); // folders (2) + all (3)

  const stale = windowsStaleKeysToRemove(
    'Software\\Classes\\Directory\\shell',
    [
      ['MakaCtx_new-md', OWNER_ID],
      ['MakaCtx_old-removed', OWNER_ID],
      ['MakaCtx_unowned', null],
      ['MakaCtx_other-owner', 'com.example.other'],
      ['VSCode', null],
    ],
    ops,
  );
  assert.deepEqual(stale, ['MakaCtx_old-removed']);
});
