/*
 * Licensed to the Apache Software Foundation (ASF) under one
 * or more contributor license agreements.  See the NOTICE file
 * distributed with this work for additional information
 * regarding copyright ownership.  The ASF licenses this file
 * to you under the Apache License, Version 2.0 (the
 * "License"); you may not use this file except in compliance
 * with the License.  You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing,
 * software distributed under the License is distributed on an
 * "AS IS" BASIS, WITHOUT WARRANTIES OR CONDITIONS OF ANY
 * KIND, either express or implied.  See the License for the
 * specific language governing permissions and limitations
 * under the License.
 */

import {
  BACKUP_PREFIX,
  CONTEXT_MENU_CONTRACT,
  MAX_TEMPLATE_BYTES,
  OWNER_ID,
  OWNER_METADATA_FILENAME,
  STAGE_PREFIX,
  WINDOWS_KEY_PREFIX,
  WINDOWS_OWNER_VALUE_NAME,
  WINDOWS_SCRIPT_OWNER_HEADER,
  type ContextMenuListOutput,
  type ContextMenuRemoveInput,
  type ContextMenuRemoveOutput,
  type ContextMenuSyncInput,
  type ContextMenuSyncOutput,
  type ExternalContextMenuEntry,
  type HostPlatform,
  type ManagedContextMenuEntry,
  type OwnershipMetadata,
} from './contract.ts';
import {
  assertMutationOperation,
  assertUserCaller,
  isSafeDirectChildName,
  parseOwnedMetadataJson,
  utf8ByteLength,
  validateId,
  validateItems,
  type HostObservation,
  type ValidatedMenuItem,
} from './guard.ts';
import {
  ALL_WINDOWS_SHELL_ROOTS,
  disambiguatedDisplayNames,
  encodeUtf16LeBase64,
  planWindowsRegistryOps,
  renderMacosDocumentWflow,
  renderMacosInfoPlist,
  renderMacosShellScript,
  renderWindowsPowershellScript,
  windowsScriptFilename,
  workflowBundleFilename,
} from './render.ts';

export const SUBPROCESS_TIMEOUT_MS = 8000;
export const MAX_STDOUT_BYTES = 2 * 1024 * 1024;
export const MAX_STDERR_BYTES = 64 * 1024;

export interface HostContext {
  invoke(request: Record<string, unknown>): Promise<unknown>;
}

interface SpawnResult {
  processId: number;
  pid?: number | null;
}

interface ReadEvent {
  kind: 'stdout' | 'stderr' | 'exit';
  data?: string;
  binary?: boolean;
  code?: number | null;
  success?: boolean;
}

export interface CommandResult {
  stdout: string;
  stderr: string;
  code: number | null;
  success: boolean;
  pid: number | null;
  stdoutTruncated: boolean;
  stderrTruncated: boolean;
}

const hostTextDecoder = new TextDecoder('utf-8', { fatal: false });

function decodeChunkData(data: string, binary: boolean): { text: string; byteLength: number } {
  if (!binary) {
    return { text: data, byteLength: utf8ByteLength(data) };
  }
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) {
    bytes[i] = raw.charCodeAt(i);
  }
  return { text: hostTextDecoder.decode(bytes), byteLength: bytes.length };
}

function randomToken(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export async function runCommandBounded(
  context: HostContext,
  options: {
    command: string;
    args: string[];
    stdin?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  },
): Promise<CommandResult> {
  const timeoutMs = options.timeoutMs ?? SUBPROCESS_TIMEOUT_MS;
  const maxStdoutBytes = options.maxStdoutBytes ?? MAX_STDOUT_BYTES;
  const maxStderrBytes = options.maxStderrBytes ?? MAX_STDERR_BYTES;

  const spawned = (await context.invoke({
    operation: 'processSpawn',
    command: options.command,
    args: options.args,
    ...(options.env ? { env: options.env } : {}),
  })) as SpawnResult;

  const processId = spawned.processId;
  const childPid =
    typeof spawned.pid === 'number' && Number.isInteger(spawned.pid) && spawned.pid > 0
      ? spawned.pid
      : null;

  let timedOut = false;
  let exited = false;
  let stdout = '';
  let stderr = '';
  let stdoutBytes = 0;
  let stderrBytes = 0;
  let stdoutTruncated = false;
  let stderrTruncated = false;
  let exitCode: number | null = null;
  let success = false;

  const timer = setTimeout(() => {
    timedOut = true;
    void context.invoke({ operation: 'processKill', processId }).catch(() => {});
  }, timeoutMs);

  const writeStdin = async (): Promise<void> => {
    if (options.stdin === undefined) return;
    await context.invoke({
      operation: 'processWrite',
      processId,
      data: options.stdin,
      binary: false,
      close: true,
    });
  };

  const readLoop = async (): Promise<void> => {
    while (true) {
      const event = (await context.invoke({
        operation: 'processRead',
        processId,
      })) as ReadEvent;

      if (event.kind === 'stdout') {
        const decoded = decodeChunkData(event.data ?? '', Boolean(event.binary));
        if (stdoutBytes < maxStdoutBytes) {
          const remaining = maxStdoutBytes - stdoutBytes;
          if (decoded.byteLength <= remaining) {
            stdout += decoded.text;
            stdoutBytes += decoded.byteLength;
          } else {
            stdout += decoded.text.slice(0, remaining);
            stdoutBytes = maxStdoutBytes;
            stdoutTruncated = true;
          }
        } else {
          stdoutTruncated = true;
        }
      } else if (event.kind === 'stderr') {
        const decoded = decodeChunkData(event.data ?? '', Boolean(event.binary));
        if (stderrBytes < maxStderrBytes) {
          const remaining = maxStderrBytes - stderrBytes;
          if (decoded.byteLength <= remaining) {
            stderr += decoded.text;
            stderrBytes += decoded.byteLength;
          } else {
            stderr += decoded.text.slice(0, remaining);
            stderrBytes = maxStderrBytes;
            stderrTruncated = true;
          }
        } else {
          stderrTruncated = true;
        }
      } else {
        exited = true;
        exitCode = typeof event.code === 'number' ? event.code : null;
        success = Boolean(event.success);
        break;
      }
    }
  };

  try {
    await Promise.all([writeStdin(), readLoop()]);
  } finally {
    clearTimeout(timer);
    if (!exited) {
      await context.invoke({ operation: 'processKill', processId }).catch(() => {});
    }
  }

  if (timedOut) {
    throw new Error(`command timed out after ${timeoutMs}ms`);
  }

  return {
    stdout,
    stderr,
    code: exitCode,
    success,
    pid: childPid,
    stdoutTruncated,
    stderrTruncated,
  };
}

async function runFirstAvailable(
  context: HostContext,
  commands: readonly string[],
  args: string[],
  options?: {
    stdin?: string;
    env?: Record<string, string>;
    timeoutMs?: number;
    maxStdoutBytes?: number;
    maxStderrBytes?: number;
  },
): Promise<CommandResult> {
  let lastError: unknown = null;
  for (const command of commands) {
    try {
      return await runCommandBounded(context, {
        command,
        args,
        ...options,
      });
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

function windowsPowerShellCandidates(): readonly string[] {
  return [
    'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe',
    'powershell.exe',
  ];
}

// Static, pre-audited PowerShell helper script executed via -EncodedCommand with all dynamic
// inputs received strictly as JSON on stdin. Zero user data is ever interpolated into code.
const WINDOWS_HELPER_PS1 = [
  "$ErrorActionPreference = 'Stop'",
  '$raw = [Console]::In.ReadToEnd()',
  '$req = $raw | ConvertFrom-Json',
  `$ownerId = '${OWNER_ID}'`,
  `$keyPrefix = '${WINDOWS_KEY_PREFIX}'`,
  `$ownerValueName = '${WINDOWS_OWNER_VALUE_NAME}'`,
  `$scriptHeader = '${WINDOWS_SCRIPT_OWNER_HEADER}'`,
  `$stagePrefix = '${STAGE_PREFIX}'`,
  `$backupPrefix = '${BACKUP_PREFIX}'`,
  '$roots = @(' + ALL_WINDOWS_SHELL_ROOTS.map((r) => `'${r}'`).join(', ') + ')',
  '$localAppData = [Environment]::GetFolderPath([Environment+SpecialFolder]::LocalApplicationData)',
  'if ([string]::IsNullOrEmpty($localAppData)) { throw "Could not resolve local application data folder." }',
  '$scriptsDir = Join-Path (Join-Path $localAppData "Maka") "context-menu-scripts"',
  'function Test-OwnedScript([string]$Path) {',
  '  if (-not (Test-Path -LiteralPath $Path)) { return $false }',
  '  $item = Get-Item -LiteralPath $Path -Force -ErrorAction SilentlyContinue',
  '  if ($null -eq $item -or $item.PSIsContainer) { return $false }',
  '  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -ne 0) { return $false }',
  '  $name = $item.Name.ToLowerInvariant()',
  '  if (-not $name.StartsWith($keyPrefix.ToLowerInvariant()) -or -not $name.EndsWith(".ps1")) { return $false }',
  '  $content = [IO.File]::ReadAllText($Path, [Text.UTF8Encoding]::new($false))',
  '  return $content.StartsWith($scriptHeader)',
  '}',
  'function Get-KeyOwner([string]$Subkey) {',
  '  $k = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($Subkey, $false)',
  '  if ($null -eq $k) { return $null }',
  '  try {',
  '    $val = $k.GetValue($ownerValueName, $null)',
  '    if ($val -is [string]) { return $val }',
  '    return $null',
  '  } finally { $k.Dispose() }',
  '}',
  'if ($req.action -eq "scriptsDir") {',
  '  @{ scriptsDir = $scriptsDir } | ConvertTo-Json -Compress',
  '  exit 0',
  '}',
  'if ($req.action -eq "list") {',
  '  $managedMap = @{}',
  '  $external = [System.Collections.ArrayList]::new()',
  '  $prefixLower = $keyPrefix.ToLowerInvariant()',
  '  foreach ($parent in $roots) {',
  '    $pk = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($parent, $false)',
  '    if ($null -eq $pk) { continue }',
  '    try {',
  '      foreach ($name in $pk.GetSubKeyNames()) {',
  '        $full = "$parent\\$name"',
  '        $ck = $pk.OpenSubKey($name, $false)',
  '        $owner = $null; $display = $name',
  '        if ($null -ne $ck) {',
  '          try {',
  '            $ov = $ck.GetValue($ownerValueName, $null)',
  '            if ($ov -is [string]) { $owner = $ov }',
  '            $mv = $ck.GetValue("MUIVerb", $null)',
  '            if ($mv -is [string] -and $mv.Length -gt 0) { $display = $mv }',
  '          } finally { $ck.Dispose() }',
  '        }',
  '        if ($name.ToLowerInvariant().StartsWith($prefixLower) -and $owner -eq $ownerId) {',
  '          $id = $name.Substring($keyPrefix.Length)',
  '          $idLower = $id.ToLowerInvariant()',
  '          if (-not $managedMap.ContainsKey($idLower)) {',
  '            $managedMap[$idLower] = @{ id = $id; name = $display; order = $managedMap.Count; path = "HKCU\\$full" }',
  '          }',
  '        } else {',
  '          [void]$external.Add(@{ name = $name; path = "HKCU\\$full" })',
  '        }',
  '      }',
  '    } finally { $pk.Dispose() }',
  '  }',
  '  $apps = [System.Collections.ArrayList]::new()',
  '  foreach ($baseDir in @($env:ProgramFiles, ${env:ProgramFiles(x86)}, (Join-Path $localAppData "Programs"))) {',
  '    if (-not [string]::IsNullOrEmpty($baseDir) -and (Test-Path -LiteralPath $baseDir)) {',
  '      Get-ChildItem -LiteralPath $baseDir -Directory -ErrorAction SilentlyContinue | Select-Object -First 40 | ForEach-Object {',
  '        Get-ChildItem -LiteralPath $_.FullName -Filter "*.exe" -File -ErrorAction SilentlyContinue | Select-Object -First 2 | ForEach-Object { [void]$apps.Add($_.FullName) }',
  '      }',
  '    }',
  '  }',
  '  @{ servicesDir = "HKCU\\Software\\Classes"; scriptsDir = $scriptsDir; managed = @($managedMap.Values); external = @($external); installedApps = @($apps | Sort-Object -Unique) } | ConvertTo-Json -Depth 6 -Compress',
  '  exit 0',
  '}',
  'if ($req.action -eq "sync") {',
  '  [IO.Directory]::CreateDirectory($scriptsDir) | Out-Null',
  '  foreach ($entry in (Get-ChildItem -LiteralPath $scriptsDir -Force -ErrorAction SilentlyContinue)) {',
  '    if ($entry.Name.StartsWith($stagePrefix) -or $entry.Name.StartsWith($backupPrefix)) {',
  '      if (($entry.Attributes -band [IO.FileAttributes]::ReparsePoint) -eq 0 -and -not $entry.PSIsContainer) {',
  '        Remove-Item -LiteralPath $entry.FullName -Force -ErrorAction SilentlyContinue',
  '      }',
  '    }',
  '  }',
  '  $desiredScripts = @{}',
  '  foreach ($sc in @($req.scripts)) {',
  '    $target = Join-Path $scriptsDir $sc.filename',
  '    if ((Test-Path -LiteralPath $target) -and -not (Test-OwnedScript $target)) {',
  '      throw "Refusing to overwrite non-Maka script at $target"',
  '    }',
  '    $desiredScripts[$sc.filename.ToLowerInvariant()] = $true',
  '  }',
  '  foreach ($op in @($req.ops)) {',
  '    $existing = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($op.fullSubkey, $false)',
  '    if ($null -ne $existing) {',
  '      try {',
  '        $owner = $existing.GetValue($ownerValueName, $null)',
  '        if ($owner -ne $ownerId) { throw "Refusing to overwrite non-Maka registry key HKCU\\$($op.fullSubkey)" }',
  '      } finally { $existing.Dispose() }',
  '    }',
  '  }',
  '  foreach ($entry in (Get-ChildItem -LiteralPath $scriptsDir -File -Force -ErrorAction SilentlyContinue)) {',
  '    if ((Test-OwnedScript $entry.FullName) -and -not $desiredScripts.ContainsKey($entry.Name.ToLowerInvariant())) {',
  '      Remove-Item -LiteralPath $entry.FullName -Force',
  '    }',
  '  }',
  '  $utf8NoBom = [Text.UTF8Encoding]::new($false)',
  '  foreach ($sc in @($req.scripts)) {',
  '    $target = Join-Path $scriptsDir $sc.filename',
  '    $stage = Join-Path $scriptsDir "$stagePrefix$($sc.id)-$([Guid]::NewGuid().ToString()).ps1"',
  '    [IO.File]::WriteAllText($stage, $sc.content, $utf8NoBom)',
  '    if (Test-Path -LiteralPath $target) {',
  '      $backup = Join-Path $scriptsDir "$backupPrefix$($sc.id)-$([Guid]::NewGuid().ToString()).ps1"',
  '      Move-Item -LiteralPath $target -Destination $backup -Force',
  '      try { Move-Item -LiteralPath $stage -Destination $target -Force } catch { Move-Item -LiteralPath $backup -Destination $target -Force -ErrorAction SilentlyContinue; Remove-Item -LiteralPath $stage -Force -ErrorAction SilentlyContinue; throw }',
  '      Remove-Item -LiteralPath $backup -Force -ErrorAction SilentlyContinue',
  '    } else {',
  '      Move-Item -LiteralPath $stage -Destination $target -Force',
  '    }',
  '  }',
  '  $removed = 0',
  '  $prefixLower = $keyPrefix.ToLowerInvariant()',
  '  foreach ($parent in $roots) {',
  '    $desiredKeys = @{}',
  '    foreach ($op in @($req.ops)) { if ($op.parentSubkey.ToLowerInvariant() -eq $parent.ToLowerInvariant()) { $desiredKeys[$op.keyName.ToLowerInvariant()] = $true } }',
  '    $pk = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($parent, $true)',
  '    if ($null -eq $pk) { continue }',
  '    try {',
  '      foreach ($name in @($pk.GetSubKeyNames())) {',
  '        $nl = $name.ToLowerInvariant()',
  '        if ($nl.StartsWith($prefixLower) -and -not $desiredKeys.ContainsKey($nl)) {',
  '          $owner = Get-KeyOwner "$parent\\$name"',
  '          if ($owner -eq $ownerId) {',
  '            $pk.DeleteSubKeyTree($name, $false)',
  '            $removed++',
  '          }',
  '        }',
  '      }',
  '    } finally { $pk.Dispose() }',
  '  }',
  '  $synced = 0',
  '  foreach ($op in @($req.ops)) {',
  '    $existed = $null -ne ([Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($op.fullSubkey, $false))',
  '    $k = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey($op.fullSubkey, $true)',
  '    try {',
  '      $k.SetValue($ownerValueName, $op.ownerMarker, [Microsoft.Win32.RegistryValueKind]::String)',
  '      $k.SetValue("", $op.displayName, [Microsoft.Win32.RegistryValueKind]::String)',
  '      $k.SetValue("MUIVerb", $op.displayName, [Microsoft.Win32.RegistryValueKind]::String)',
  '      $ck = $k.CreateSubKey("command", $true)',
  '      try { $ck.SetValue("", $op.command, [Microsoft.Win32.RegistryValueKind]::String) } finally { $ck.Dispose() }',
  '    } catch {',
  '      $k.Dispose()',
  '      if (-not $existed) {',
  '        $pk = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($op.parentSubkey, $true)',
  '        if ($null -ne $pk) { try { $pk.DeleteSubKeyTree($op.keyName, $false) } finally { $pk.Dispose() } }',
  '      }',
  '      throw',
  '    }',
  '    $k.Dispose()',
  '    $synced++',
  '  }',
  '  @{ syncedCount = $synced; removedCount = $removed; servicesDir = "HKCU\\Software\\Classes"; flushed = $true } | ConvertTo-Json -Compress',
  '  exit 0',
  '}',
  'if ($req.action -eq "remove") {',
  '  $id = [string]$req.id',
  '  $keyName = "$keyPrefix$id"',
  '  $scriptPath = Join-Path $scriptsDir "$keyName.ps1"',
  '  if ((Test-Path -LiteralPath $scriptPath) -and -not (Test-OwnedScript $scriptPath)) {',
  '    throw "Refusing to remove non-Maka script at $scriptPath"',
  '  }',
  '  foreach ($parent in $roots) {',
  '    $full = "$parent\\$keyName"',
  '    $existing = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($full, $false)',
  '    if ($null -ne $existing) {',
  '      try {',
  '        if ($existing.GetValue($ownerValueName, $null) -ne $ownerId) { throw "Refusing to remove non-Maka registry key HKCU\\$full" }',
  '      } finally { $existing.Dispose() }',
  '    }',
  '  }',
  '  $removed = $false',
  '  foreach ($parent in $roots) {',
  '    $pk = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey($parent, $true)',
  '    if ($null -eq $pk) { continue }',
  '    try {',
  '      if ($null -ne $pk.OpenSubKey($keyName, $false)) {',
  '        $pk.DeleteSubKeyTree($keyName, $false)',
  '        $removed = $true',
  '      }',
  '    } finally { $pk.Dispose() }',
  '  }',
  '  if (Test-OwnedScript $scriptPath) {',
  '    Remove-Item -LiteralPath $scriptPath -Force',
  '    $removed = $true',
  '  }',
  '  @{ removed = $removed; servicesDir = "HKCU\\Software\\Classes"; flushed = $true } | ConvertTo-Json -Compress',
  '  exit 0',
  '}',
  'throw "Unsupported action"',
].join('\r\n');

export interface ContextMenuServiceOptions {
  timeoutMs?: number;
  platformOverride?: HostPlatform;
  /** Unit-test only directory injection for macOS workflow storage. */
  macosServicesDirOverride?: string;
  /** Unit-test only hook to skip /System/Library/CoreServices/pbs -flush. */
  skipMacosFlush?: boolean;
}

export function createContextMenuService(options?: ContextMenuServiceOptions) {
  const timeoutMs = options?.timeoutMs ?? SUBPROCESS_TIMEOUT_MS;
  let detectedPlatform: HostPlatform | null = options?.platformOverride ?? null;
  let cachedHome: string | null = null;
  let cachedWindowsScriptsDir: string | null = null;
  let opTail: Promise<void> = Promise.resolve();
  let closed = false;

  async function runSerialized<T>(task: () => Promise<T>): Promise<T> {
    const previous = opTail;
    let release!: () => void;
    opTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await previous;
    try {
      return await task();
    } finally {
      release();
    }
  }

  async function detectPlatform(context: HostContext): Promise<HostPlatform> {
    if (detectedPlatform) return detectedPlatform;
    try {
      const uname = await runFirstAvailable(
        context,
        ['/usr/bin/uname', '/bin/uname', 'uname'],
        ['-s'],
        { env: { LC_ALL: 'C' }, timeoutMs, maxStdoutBytes: 1024, maxStderrBytes: 4096 },
      );
      if (uname.success) {
        const os = uname.stdout.trim().toLowerCase();
        if (os === 'darwin') {
          detectedPlatform = 'macos';
          return detectedPlatform;
        }
        if (os === 'linux') {
          detectedPlatform = 'linux';
          return detectedPlatform;
        }
      }
    } catch {
      // Fall through to Windows detection.
    }
    try {
      const ps = await runFirstAvailable(
        context,
        windowsPowerShellCandidates(),
        ['-NoProfile', '-NonInteractive', '-Command', '[System.Environment]::OSVersion.Platform'],
        { timeoutMs, maxStdoutBytes: 1024, maxStderrBytes: 4096 },
      );
      if (ps.success && ps.stdout.trim().toLowerCase().includes('win')) {
        detectedPlatform = 'windows';
        return detectedPlatform;
      }
    } catch {
      // Fall back to unsupported.
    }
    detectedPlatform = 'linux';
    return detectedPlatform;
  }

  async function resolveMacosHome(context: HostContext): Promise<string> {
    if (cachedHome) return cachedHome;
    const out = await runCommandBounded(context, {
      command: '/usr/bin/printenv',
      args: ['HOME'],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: 4096,
      maxStderrBytes: 4096,
    });
    const home = out.stdout.replace(/[\r\n]+$/, '');
    if (!out.success || !home.startsWith('/') || /[\x00-\x1f\x7f]/.test(home)) {
      throw new Error('Could not resolve the home directory.');
    }
    cachedHome = home.replace(/\/+$/, '') || '/';
    return cachedHome;
  }

  async function resolveMacosServicesDir(context: HostContext): Promise<string> {
    if (options?.macosServicesDirOverride) {
      return options.macosServicesDirOverride.replace(/\/+$/, '');
    }
    const home = await resolveMacosHome(context);
    return `${home}/Library/Services`;
  }

  async function statTypesMacos(
    context: HostContext,
    paths: readonly string[],
  ): Promise<string[] | null> {
    if (paths.length === 0) return [];
    const out = await runCommandBounded(context, {
      command: '/usr/bin/stat',
      args: ['-f', '%HT', '--', ...paths],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: 8192,
      maxStderrBytes: 4096,
    });
    if (!out.success) return null;
    const lines = out.stdout
      .replace(/\r?\n$/, '')
      .split(/\r?\n/)
      .filter((line) => line.length > 0);
    if (lines.length !== paths.length) return null;
    return lines;
  }

  async function listDirNamesMacos(context: HostContext, dir: string): Promise<string[]> {
    const types = await statTypesMacos(context, [dir]);
    if (!types || types[0] !== 'Directory') return [];
    const out = await runCommandBounded(context, {
      command: '/bin/ls',
      args: ['-1A', '--', dir],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: MAX_STDOUT_BYTES,
      maxStderrBytes: MAX_STDERR_BYTES,
    });
    if (!out.success) {
      throw new Error(`Could not read directory ${dir}: ${out.stderr.trim() || 'ls failed'}`);
    }
    return out.stdout
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line.length > 0 && isSafeDirectChildName(line));
  }

  async function readOwnedMetadataMacos(
    context: HostContext,
    servicesDir: string,
    bundleName: string,
  ): Promise<OwnershipMetadata | null> {
    if (!isSafeDirectChildName(bundleName) || !bundleName.toLowerCase().endsWith('.workflow')) {
      return null;
    }
    const bundleDir = `${servicesDir}/${bundleName}`;
    const contentsDir = `${bundleDir}/Contents`;
    const resourcesDir = `${contentsDir}/Resources`;
    const markerPath = `${resourcesDir}/${OWNER_METADATA_FILENAME}`;

    // Verify every path segment via lstat (stat without -L) so symlinked Contents/Resources
    // inside a crafted bundle can never spoof ownership or redirect deletion outside Services.
    const types = await statTypesMacos(context, [
      bundleDir,
      contentsDir,
      resourcesDir,
      markerPath,
    ]);
    if (
      !types ||
      types[0] !== 'Directory' ||
      types[1] !== 'Directory' ||
      types[2] !== 'Directory' ||
      types[3] !== 'Regular File'
    ) {
      return null;
    }

    const raw = await runCommandBounded(context, {
      command: '/bin/cat',
      args: ['--', markerPath],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: 64 * 1024,
      maxStderrBytes: 4096,
    });
    if (!raw.success || raw.stdoutTruncated) {
      return null;
    }
    return parseOwnedMetadataJson(raw.stdout, bundleName);
  }

  async function writeFileMacos(
    context: HostContext,
    filePath: string,
    content: string,
  ): Promise<void> {
    const out = await runCommandBounded(context, {
      command: '/usr/bin/tee',
      args: ['--', filePath],
      stdin: content,
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: MAX_TEMPLATE_BYTES * 2 + 65536,
      maxStderrBytes: 8192,
    });
    if (!out.success) {
      throw new Error(`Could not write ${filePath}: ${out.stderr.trim() || 'tee failed'}`);
    }
  }

  async function cleanupStaleStagingMacos(
    context: HostContext,
    servicesDir: string,
  ): Promise<void> {
    const names = await listDirNamesMacos(context, servicesDir).catch(() => [] as string[]);
    for (const name of names) {
      if (!name.startsWith(STAGE_PREFIX) && !name.startsWith(BACKUP_PREFIX)) {
        continue;
      }
      const childPath = `${servicesDir}/${name}`;
      const types = await statTypesMacos(context, [childPath]);
      if (!types) continue;
      if (types[0] === 'Directory' || types[0] === 'Regular File') {
        await runCommandBounded(context, {
          command: '/bin/rm',
          args: ['-rf', '--', childPath],
          env: { LC_ALL: 'C' },
          timeoutMs,
          maxStdoutBytes: 4096,
          maxStderrBytes: 4096,
        }).catch(() => {});
      }
    }
  }

  async function replaceWorkflowAtomicallyMacos(
    context: HostContext,
    stagingDir: string,
    targetDir: string,
    backupDir: string,
  ): Promise<void> {
    const targetTypes = await statTypesMacos(context, [targetDir]);
    if (targetTypes !== null) {
      const backupMove = await runCommandBounded(context, {
        command: '/bin/mv',
        args: ['--', targetDir, backupDir],
        env: { LC_ALL: 'C' },
        timeoutMs,
        maxStdoutBytes: 4096,
        maxStderrBytes: 8192,
      });
      if (!backupMove.success) {
        await runCommandBounded(context, {
          command: '/bin/rm',
          args: ['-rf', '--', stagingDir],
          env: { LC_ALL: 'C' },
          timeoutMs,
        }).catch(() => {});
        throw new Error(
          `Could not back up existing workflow ${targetDir}: ${backupMove.stderr.trim()}`,
        );
      }

      const installMove = await runCommandBounded(context, {
        command: '/bin/mv',
        args: ['--', stagingDir, targetDir],
        env: { LC_ALL: 'C' },
        timeoutMs,
        maxStdoutBytes: 4096,
        maxStderrBytes: 8192,
      });
      if (!installMove.success) {
        // Roll back previous workflow on install failure.
        await runCommandBounded(context, {
          command: '/bin/mv',
          args: ['--', backupDir, targetDir],
          env: { LC_ALL: 'C' },
          timeoutMs,
        }).catch(() => {});
        await runCommandBounded(context, {
          command: '/bin/rm',
          args: ['-rf', '--', stagingDir],
          env: { LC_ALL: 'C' },
          timeoutMs,
        }).catch(() => {});
        throw new Error(
          `Could not install workflow ${targetDir}: ${installMove.stderr.trim()}`,
        );
      }

      await runCommandBounded(context, {
        command: '/bin/rm',
        args: ['-rf', '--', backupDir],
        env: { LC_ALL: 'C' },
        timeoutMs,
      }).catch(() => {});
      return;
    }

    const installMove = await runCommandBounded(context, {
      command: '/bin/mv',
      args: ['--', stagingDir, targetDir],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: 4096,
      maxStderrBytes: 8192,
    });
    if (!installMove.success) {
      await runCommandBounded(context, {
        command: '/bin/rm',
        args: ['-rf', '--', stagingDir],
        env: { LC_ALL: 'C' },
        timeoutMs,
      }).catch(() => {});
      throw new Error(
        `Could not install workflow ${targetDir}: ${installMove.stderr.trim()}`,
      );
    }
  }

  async function flushMacosServices(context: HostContext): Promise<boolean> {
    if (options?.skipMacosFlush) return true;
    try {
      const out = await runCommandBounded(context, {
        command: '/System/Library/CoreServices/pbs',
        args: ['-flush'],
        env: { LC_ALL: 'C' },
        timeoutMs,
        maxStdoutBytes: 4096,
        maxStderrBytes: 4096,
      });
      return out.success;
    } catch {
      return false;
    }
  }

  async function listInstalledAppsMacos(context: HostContext): Promise<string[]> {
    const dirs = ['/Applications', '/System/Applications', '/System/Applications/Utilities'];
    if (!options?.macosServicesDirOverride) {
      try {
        const home = await resolveMacosHome(context);
        dirs.push(`${home}/Applications`);
      } catch {
        // Ignore home Applications if HOME could not be resolved.
      }
    }
    const seen = new Set<string>();
    const apps: string[] = [];
    for (const dir of dirs) {
      const names = await listDirNamesMacos(context, dir).catch(() => [] as string[]);
      for (const name of names) {
        if (!name.endsWith('.app')) continue;
        const full = `${dir}/${name}`;
        const key = full.toLowerCase();
        if (!seen.has(key)) {
          seen.add(key);
          apps.push(full);
        }
      }
    }
    apps.sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    return apps;
  }

  async function listMacos(context: HostContext): Promise<ContextMenuListOutput> {
    const servicesDir = await resolveMacosServicesDir(context);
    const names = await listDirNamesMacos(context, servicesDir);
    const managed: ManagedContextMenuEntry[] = [];
    const external: ExternalContextMenuEntry[] = [];

    for (const name of names) {
      if (!name.toLowerCase().endsWith('.workflow')) continue;
      const fullPath = `${servicesDir}/${name}`;
      const owned = await readOwnedMetadataMacos(context, servicesDir, name);
      if (owned) {
        managed.push({
          id: owned.id,
          name: owned.name,
          order: owned.order,
          path: fullPath,
          scope: owned.scope ?? null,
          actionKind: owned.actionKind ?? null,
        });
      } else {
        const stem = name.slice(0, -'.workflow'.length);
        if (stem.length > 0) {
          external.push({ name: stem, path: fullPath });
        }
      }
    }

    managed.sort((a, b) => a.order - b.order || a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    external.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    const installedApps = await listInstalledAppsMacos(context);

    return {
      supported: true,
      platform: 'macos',
      servicesDir,
      managed,
      external,
      installedApps,
    };
  }

  async function syncMacos(
    context: HostContext,
    items: readonly ValidatedMenuItem[],
  ): Promise<ContextMenuSyncOutput> {
    const servicesDir = await resolveMacosServicesDir(context);
    const mkdirOut = await runCommandBounded(context, {
      command: '/bin/mkdir',
      args: ['-p', '--', servicesDir],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: 4096,
      maxStderrBytes: 8192,
    });
    if (!mkdirOut.success) {
      throw new Error(
        `Could not prepare Services directory: ${mkdirOut.stderr.trim() || 'mkdir failed'}`,
      );
    }

    await cleanupStaleStagingMacos(context, servicesDir);

    const enabledItems = items.filter((item) => item.enabled);
    const displayNames = disambiguatedDisplayNames(enabledItems);
    const desiredLower = new Set(
      enabledItems.map((item) => workflowBundleFilename(item.id).toLowerCase()),
    );

    // Refuse any non-Maka collision BEFORE deleting or replacing existing Maka workflows.
    for (const item of enabledItems) {
      const bundleName = workflowBundleFilename(item.id);
      const targetDir = `${servicesDir}/${bundleName}`;
      const exists = (await statTypesMacos(context, [targetDir])) !== null;
      if (exists) {
        const owned = await readOwnedMetadataMacos(context, servicesDir, bundleName);
        if (!owned) {
          throw new Error(`Refusing to overwrite non-Maka workflow bundle at ${targetDir}`);
        }
      }
    }

    let removedCount = 0;
    const existingNames = await listDirNamesMacos(context, servicesDir);
    for (const name of existingNames) {
      if (!name.toLowerCase().endsWith('.workflow')) continue;
      const owned = await readOwnedMetadataMacos(context, servicesDir, name);
      if (!owned) continue;
      if (!desiredLower.has(name.toLowerCase())) {
        const rmOut = await runCommandBounded(context, {
          command: '/bin/rm',
          args: ['-rf', '--', `${servicesDir}/${name}`],
          env: { LC_ALL: 'C' },
          timeoutMs,
          maxStdoutBytes: 4096,
          maxStderrBytes: 8192,
        });
        if (!rmOut.success) {
          throw new Error(`Could not remove disabled workflow ${name}: ${rmOut.stderr.trim()}`);
        }
        removedCount += 1;
      }
    }

    let syncedCount = 0;
    const managedIds: string[] = [];
    for (let i = 0; i < enabledItems.length; i += 1) {
      const item = enabledItems[i]!;
      const displayName = displayNames[i]!;
      const bundleName = workflowBundleFilename(item.id);
      const targetDir = `${servicesDir}/${bundleName}`;

      const exists = (await statTypesMacos(context, [targetDir])) !== null;
      if (exists) {
        const owned = await readOwnedMetadataMacos(context, servicesDir, bundleName);
        if (!owned) {
          throw new Error(`Refusing to overwrite non-Maka workflow bundle at ${targetDir}`);
        }
      }

      const token = randomToken();
      const stagingDir = `${servicesDir}/${STAGE_PREFIX}${item.id}-${token}`;
      const backupDir = `${servicesDir}/${BACKUP_PREFIX}${item.id}-${token}`;
      const contentsDir = `${stagingDir}/Contents`;
      const resourcesDir = `${contentsDir}/Resources`;

      try {
        const mkStage = await runCommandBounded(context, {
          command: '/bin/mkdir',
          args: ['-p', '--', resourcesDir],
          env: { LC_ALL: 'C' },
          timeoutMs,
          maxStdoutBytes: 4096,
          maxStderrBytes: 8192,
        });
        if (!mkStage.success) {
          throw new Error(
            `Could not create workflow directories: ${mkStage.stderr.trim() || 'mkdir failed'}`,
          );
        }

        const script = renderMacosShellScript(item.action);
        const infoPlist = renderMacosInfoPlist(item, displayName);
        const documentWflow = renderMacosDocumentWflow(item, script);
        const metadata: OwnershipMetadata = {
          owner: OWNER_ID,
          version: 1,
          id: item.id,
          name: displayName,
          order: item.order,
          scope: item.scope,
          actionKind: item.action.kind,
        };

        await writeFileMacos(context, `${contentsDir}/Info.plist`, infoPlist);
        await writeFileMacos(context, `${contentsDir}/document.wflow`, documentWflow);
        await writeFileMacos(
          context,
          `${resourcesDir}/${OWNER_METADATA_FILENAME}`,
          JSON.stringify(metadata, null, 2) + '\n',
        );
      } catch (err) {
        await runCommandBounded(context, {
          command: '/bin/rm',
          args: ['-rf', '--', stagingDir],
          env: { LC_ALL: 'C' },
          timeoutMs,
        }).catch(() => {});
        throw err;
      }

      await replaceWorkflowAtomicallyMacos(context, stagingDir, targetDir, backupDir);
      syncedCount += 1;
      managedIds.push(item.id);
    }

    const flushed = await flushMacosServices(context);
    return {
      syncedCount,
      removedCount,
      servicesDir,
      flushed,
      managedIds,
    };
  }

  async function removeMacos(
    context: HostContext,
    id: string,
  ): Promise<ContextMenuRemoveOutput> {
    const servicesDir = await resolveMacosServicesDir(context);
    const bundleName = workflowBundleFilename(id);
    const targetDir = `${servicesDir}/${bundleName}`;

    const exists = (await statTypesMacos(context, [targetDir])) !== null;
    if (!exists) {
      return { removed: false, id, servicesDir, flushed: false };
    }

    const owned = await readOwnedMetadataMacos(context, servicesDir, bundleName);
    if (!owned) {
      throw new Error(`Refusing to remove non-Maka workflow bundle at ${targetDir}`);
    }

    const rmOut = await runCommandBounded(context, {
      command: '/bin/rm',
      args: ['-rf', '--', targetDir],
      env: { LC_ALL: 'C' },
      timeoutMs,
      maxStdoutBytes: 4096,
      maxStderrBytes: 8192,
    });
    if (!rmOut.success) {
      throw new Error(`Could not remove workflow ${bundleName}: ${rmOut.stderr.trim()}`);
    }

    const flushed = await flushMacosServices(context);
    return { removed: true, id, servicesDir, flushed };
  }

  async function runWindowsHelper<T>(
    context: HostContext,
    payload: Record<string, unknown>,
  ): Promise<T> {
    const encoded = encodeUtf16LeBase64(WINDOWS_HELPER_PS1);
    const out = await runFirstAvailable(
      context,
      windowsPowerShellCandidates(),
      ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-EncodedCommand', encoded],
      {
        stdin: JSON.stringify(payload),
        timeoutMs: Math.max(timeoutMs, 12000),
        maxStdoutBytes: MAX_STDOUT_BYTES,
        maxStderrBytes: MAX_STDERR_BYTES,
      },
    );
    if (!out.success) {
      const detail = (out.stderr || out.stdout).trim();
      throw new Error(detail || 'Windows context menu helper failed.');
    }
    const trimmed = out.stdout.trim();
    if (!trimmed) {
      throw new Error('Windows context menu helper returned empty output.');
    }
    return JSON.parse(trimmed) as T;
  }

  async function resolveWindowsScriptsDir(context: HostContext): Promise<string> {
    if (cachedWindowsScriptsDir) return cachedWindowsScriptsDir;
    const res = await runWindowsHelper<{ scriptsDir: string }>(context, { action: 'scriptsDir' });
    if (!res.scriptsDir) {
      throw new Error('Could not resolve Windows scripts directory.');
    }
    cachedWindowsScriptsDir = res.scriptsDir;
    return cachedWindowsScriptsDir;
  }

  async function listWindows(context: HostContext): Promise<ContextMenuListOutput> {
    const res = await runWindowsHelper<{
      servicesDir: string;
      scriptsDir?: string;
      managed?: ManagedContextMenuEntry[];
      external?: ExternalContextMenuEntry[];
      installedApps?: string[];
    }>(context, { action: 'list' });
    if (res.scriptsDir) cachedWindowsScriptsDir = res.scriptsDir;
    const managed = Array.isArray(res.managed) ? res.managed : [];
    const external = Array.isArray(res.external) ? res.external : [];
    const installedApps = Array.isArray(res.installedApps) ? res.installedApps : [];
    external.sort((a, b) => a.name.toLowerCase().localeCompare(b.name.toLowerCase()));
    return {
      supported: true,
      platform: 'windows',
      servicesDir: res.servicesDir || 'HKCU\\Software\\Classes',
      managed,
      external,
      installedApps,
    };
  }

  async function syncWindows(
    context: HostContext,
    items: readonly ValidatedMenuItem[],
  ): Promise<ContextMenuSyncOutput> {
    const scriptsDir = await resolveWindowsScriptsDir(context);
    const enabledItems = items.filter((item) => item.enabled);
    const scripts: Array<{ id: string; filename: string; content: string }> = [];
    const scriptPaths = new Map<string, string>();

    for (const item of enabledItems) {
      const content = renderWindowsPowershellScript(item.action);
      if (content !== null) {
        const filename = windowsScriptFilename(item.id);
        scripts.push({ id: item.id, filename, content });
        scriptPaths.set(item.id.toLowerCase(), `${scriptsDir}\\${filename}`);
      }
    }

    const ops = planWindowsRegistryOps(items, scriptPaths);
    const res = await runWindowsHelper<{
      syncedCount: number;
      removedCount: number;
      servicesDir: string;
      flushed: boolean;
    }>(context, {
      action: 'sync',
      scripts,
      ops,
    });

    return {
      syncedCount: res.syncedCount,
      removedCount: res.removedCount,
      servicesDir: res.servicesDir || 'HKCU\\Software\\Classes',
      flushed: Boolean(res.flushed),
      managedIds: enabledItems.map((item) => item.id),
    };
  }

  async function removeWindows(
    context: HostContext,
    id: string,
  ): Promise<ContextMenuRemoveOutput> {
    const res = await runWindowsHelper<{
      removed: boolean;
      servicesDir: string;
      flushed: boolean;
    }>(context, {
      action: 'remove',
      id,
    });
    return {
      removed: Boolean(res.removed),
      id,
      servicesDir: res.servicesDir || 'HKCU\\Software\\Classes',
      flushed: Boolean(res.flushed),
    };
  }

  return {
    close() {
      closed = true;
    },

    async list(
      _input: Record<string, never> | null | undefined,
      observation: HostObservation | null | undefined,
      context: HostContext,
    ): Promise<ContextMenuListOutput> {
      if (closed) throw new Error('context_menu_stopping');
      assertUserCaller(observation);

      return runSerialized(async () => {
        if (closed) throw new Error('context_menu_stopping');
        const platform = await detectPlatform(context);
        if (platform === 'macos') return listMacos(context);
        if (platform === 'windows') return listWindows(context);
        return {
          supported: false,
          platform: 'linux',
          servicesDir: '',
          managed: [],
          external: [],
          installedApps: [],
        };
      });
    },

    async sync(
      rawInput: ContextMenuSyncInput | null | undefined,
      observation: HostObservation | null | undefined,
      context: HostContext,
    ): Promise<ContextMenuSyncOutput> {
      if (closed) throw new Error('context_menu_stopping');
      assertUserCaller(observation);
      assertMutationOperation(observation);

      if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        throw new Error('Context menu sync input must be an object.');
      }
      const validated = validateItems(rawInput.items);

      return runSerialized(async () => {
        if (closed) throw new Error('context_menu_stopping');
        const platform = await detectPlatform(context);
        if (platform === 'macos') return syncMacos(context, validated);
        if (platform === 'windows') return syncWindows(context, validated);
        throw new Error('System context menu integration requires macOS or Windows.');
      });
    },

    async remove(
      rawInput: ContextMenuRemoveInput | null | undefined,
      observation: HostObservation | null | undefined,
      context: HostContext,
    ): Promise<ContextMenuRemoveOutput> {
      if (closed) throw new Error('context_menu_stopping');
      assertUserCaller(observation);
      assertMutationOperation(observation);

      if (!rawInput || typeof rawInput !== 'object' || Array.isArray(rawInput)) {
        throw new Error('Context menu remove input must be an object.');
      }
      const id = validateId(rawInput.id);

      return runSerialized(async () => {
        if (closed) throw new Error('context_menu_stopping');
        const platform = await detectPlatform(context);
        if (platform === 'macos') return removeMacos(context, id);
        if (platform === 'windows') return removeWindows(context, id);
        throw new Error('System context menu integration requires macOS or Windows.');
      });
    },
  };
}

const defaultService = createContextMenuService();

export const contextMenuService = {
  list: defaultService.list,
  sync: defaultService.sync,
  remove: defaultService.remove,
};

export function activate() {
  return {
    contextMenu: {
      contract: CONTEXT_MENU_CONTRACT,
      service: ['contextMenuService'],
    },
  };
}

export function close() {
  defaultService.close();
}
