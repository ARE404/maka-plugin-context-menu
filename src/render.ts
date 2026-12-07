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
  OWNER_ID,
  WINDOWS_KEY_PREFIX,
  WINDOWS_SCRIPT_OWNER_HEADER,
  type MenuScope,
} from './contract.ts';
import type { ValidatedMenuAction, ValidatedMenuItem } from './guard.ts';

export interface WindowsRegistryOp {
  parentSubkey: string;
  keyName: string;
  fullSubkey: string;
  displayName: string;
  ownerMarker: string;
  order: number;
  command: string;
}

export const ALL_WINDOWS_SHELL_ROOTS = [
  'Software\\Classes\\*\\shell',
  'Software\\Classes\\Directory\\shell',
  'Software\\Classes\\Directory\\Background\\shell',
] as const;

const utf8Encoder = new TextEncoder();

export function encodeBytesBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, Math.min(i + chunkSize, bytes.length));
    for (let j = 0; j < slice.length; j += 1) {
      binary += String.fromCharCode(slice[j]!);
    }
  }
  return btoa(binary);
}

export function encodeUtf8Base64(value: string): string {
  return encodeBytesBase64(utf8Encoder.encode(value));
}

export function encodeUtf16LeBase64(value: string): string {
  const bytes = new Uint8Array(value.length * 2);
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    bytes[i * 2] = code & 0xff;
    bytes[i * 2 + 1] = (code >> 8) & 0xff;
  }
  return encodeBytesBase64(bytes);
}

export function macosSendFileTypes(scope: MenuScope): readonly string[] {
  switch (scope) {
    case 'files':
      return ['public.data'];
    case 'folders':
      return ['public.folder'];
    case 'all':
      return ['public.item'];
  }
}

export function macosServiceInputType(scope: MenuScope): string {
  switch (scope) {
    case 'files':
      return 'com.apple.Automator.fileSystemObject.document';
    case 'folders':
      return 'com.apple.Automator.fileSystemObject.folder';
    case 'all':
      return 'com.apple.Automator.fileSystemObject';
  }
}

export function windowsScopeRoots(scope: MenuScope): readonly (readonly [string, boolean])[] {
  switch (scope) {
    case 'files':
      return [['Software\\Classes\\*\\shell', false]];
    case 'folders':
      return [
        ['Software\\Classes\\Directory\\shell', false],
        ['Software\\Classes\\Directory\\Background\\shell', true],
      ];
    case 'all':
      return [
        ['Software\\Classes\\*\\shell', false],
        ['Software\\Classes\\Directory\\shell', false],
        ['Software\\Classes\\Directory\\Background\\shell', true],
      ];
  }
}

export function shellSingleQuote(value: string): string {
  let quoted = "'";
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === "'") {
      quoted += "'\\''";
    } else {
      quoted += ch;
    }
  }
  quoted += "'";
  return quoted;
}

export function xmlEscape(value: string): string {
  let escaped = '';
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    switch (ch) {
      case '&':
        escaped += '&amp;';
        break;
      case '<':
        escaped += '&lt;';
        break;
      case '>':
        escaped += '&gt;';
        break;
      case '"':
        escaped += '&quot;';
        break;
      case "'":
        escaped += '&apos;';
        break;
      default:
        escaped += ch;
        break;
    }
  }
  return escaped;
}

export function disambiguatedDisplayNames(items: readonly ValidatedMenuItem[]): string[] {
  const counts = new Map<string, number>();
  const used = new Set<string>();
  const names: string[] = [];

  for (const item of items) {
    const key = item.name.toLowerCase();
    const count = (counts.get(key) ?? 0) + 1;
    counts.set(key, count);
    let candidate = count === 1 ? item.name : `${item.name} (${count})`;
    let suffix = count;
    while (used.has(candidate.toLowerCase())) {
      suffix += 1;
      candidate = `${item.name} (${suffix})`;
    }
    used.add(candidate.toLowerCase());
    names.push(candidate);
  }
  return names;
}

export function deterministicUuid(tag: string, id: string): string {
  const MASK64 = 0xffffffffffffffffn;
  const FNV_PRIME = 0x00000100000001b3n;
  let h1 = 0xcbf29ce484222325n;
  let h2 = 0x84222325cbf29ce4n;
  const inputBytes = utf8Encoder.encode(`${OWNER_ID}:${tag}:${id}`);
  for (let i = 0; i < inputBytes.length; i += 1) {
    const b = BigInt(inputBytes[i]!);
    h1 = ((h1 ^ b) * FNV_PRIME) & MASK64;
    h2 = ((h2 * FNV_PRIME) & MASK64) ^ b;
  }

  const bytes = new Uint8Array(16);
  for (let i = 0; i < 8; i += 1) {
    bytes[i] = Number((h1 >> BigInt((7 - i) * 8)) & 0xffn);
    bytes[8 + i] = Number((h2 >> BigInt((7 - i) * 8)) & 0xffn);
  }
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;

  const hex: string[] = [];
  for (let i = 0; i < 16; i += 1) {
    hex.push(bytes[i]!.toString(16).padStart(2, '0').toUpperCase());
  }
  return [
    hex.slice(0, 4).join(''),
    hex.slice(4, 6).join(''),
    hex.slice(6, 8).join(''),
    hex.slice(8, 10).join(''),
    hex.slice(10, 16).join(''),
  ].join('-');
}

export function workflowBundleFilename(id: string): string {
  return `Maka-${id}.workflow`;
}

export function renderMacosShellScript(action: ValidatedMenuAction): string {
  switch (action.kind) {
    case 'new_file': {
      const quotedBase = shellSingleQuote(action.defaultName);
      const quotedExt = shellSingleQuote(action.extension);
      const quotedTemplate = shellSingleQuote(action.template);
      // set -C (noclobber) and -L prevent overwriting targets through dangling symlinks.
      return [
        '#!/bin/sh',
        'set -euC',
        'if [ "$#" -lt 1 ]; then exit 0; fi',
        'target="$1"',
        'if [ -d "$target" ]; then',
        '  dir="$target"',
        'else',
        '  dir=$(dirname -- "$target")',
        'fi',
        `base=${quotedBase}`,
        `ext=${quotedExt}`,
        'candidate="$dir/$base$ext"',
        'n=1',
        'while [ -e "$candidate" ] || [ -L "$candidate" ]; do',
        '  candidate="$dir/$base $n$ext"',
        '  n=$((n + 1))',
        'done',
        `printf '%s' ${quotedTemplate} > "$candidate"`,
        '',
      ].join('\n');
    }
    case 'open_with': {
      const quotedApp = shellSingleQuote(action.appPath);
      return [
        '#!/bin/sh',
        'set -eu',
        'if [ "$#" -lt 1 ]; then exit 0; fi',
        `exec /usr/bin/open -a ${quotedApp} -- "$@"`,
        '',
      ].join('\n');
    }
    case 'copy_path': {
      // Automator runs under the C locale by default; UTF-8 prevents mangling non-ASCII paths.
      return [
        '#!/bin/sh',
        'set -eu',
        'if [ "$#" -lt 1 ]; then exit 0; fi',
        'if [ "$#" -eq 1 ]; then',
        "  printf '%s' \"$1\" | LC_CTYPE=UTF-8 /usr/bin/pbcopy",
        'else',
        "  printf '%s\\n' \"$@\" | LC_CTYPE=UTF-8 /usr/bin/pbcopy",
        'fi',
        '',
      ].join('\n');
    }
    case 'custom_command':
      return `#!/bin/sh\nset -eu\n${action.command}\n`;
  }
}

export function renderMacosInfoPlist(item: ValidatedMenuItem, displayName: string): string {
  const bundleId = xmlEscape(`${OWNER_ID}.${item.id}`);
  const escapedName = xmlEscape(displayName);
  const sendTypes = macosSendFileTypes(item.scope)
    .map((uti) => `\t\t\t\t<string>${xmlEscape(uti)}</string>\n`)
    .join('');

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n' +
    '<dict>\n' +
    '\t<key>CFBundleDevelopmentRegion</key>\n' +
    '\t<string>en_US</string>\n' +
    '\t<key>CFBundleIdentifier</key>\n' +
    `\t<string>${bundleId}</string>\n` +
    '\t<key>CFBundleName</key>\n' +
    `\t<string>${escapedName}</string>\n` +
    '\t<key>CFBundleShortVersionString</key>\n' +
    '\t<string>1.0</string>\n' +
    '\t<key>NSServices</key>\n' +
    '\t<array>\n' +
    '\t\t<dict>\n' +
    '\t\t\t<key>NSBackgroundColorName</key>\n' +
    '\t\t\t<string>background</string>\n' +
    '\t\t\t<key>NSIconName</key>\n' +
    '\t\t\t<string>NSActionTemplate</string>\n' +
    '\t\t\t<key>NSMenuItem</key>\n' +
    '\t\t\t<dict>\n' +
    '\t\t\t\t<key>default</key>\n' +
    `\t\t\t\t<string>${escapedName}</string>\n` +
    '\t\t\t</dict>\n' +
    '\t\t\t<key>NSMessage</key>\n' +
    '\t\t\t<string>runWorkflowAsService</string>\n' +
    '\t\t\t<key>NSRequiredContext</key>\n' +
    '\t\t\t<dict>\n' +
    '\t\t\t\t<key>NSApplicationIdentifier</key>\n' +
    '\t\t\t\t<string>com.apple.finder</string>\n' +
    '\t\t\t</dict>\n' +
    '\t\t\t<key>NSSendFileTypes</key>\n' +
    '\t\t\t<array>\n' +
    sendTypes +
    '\t\t\t</array>\n' +
    '\t\t</dict>\n' +
    '\t</array>\n' +
    '</dict>\n' +
    '</plist>\n'
  );
}

export function renderMacosDocumentWflow(item: ValidatedMenuItem, script: string): string {
  const actionUuid = deterministicUuid('action', item.id);
  const inputUuid = deterministicUuid('input', item.id);
  const outputUuid = deterministicUuid('output', item.id);
  const escapedScript = xmlEscape(script);
  const inputType = xmlEscape(macosServiceInputType(item.scope));

  return (
    '<?xml version="1.0" encoding="UTF-8"?>\n' +
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
    '<plist version="1.0">\n' +
    '<dict>\n' +
    '\t<key>AMApplicationBuild</key>\n' +
    '\t<string>523</string>\n' +
    '\t<key>AMApplicationVersion</key>\n' +
    '\t<string>2.10</string>\n' +
    '\t<key>AMDocumentVersion</key>\n' +
    '\t<string>2</string>\n' +
    '\t<key>actions</key>\n' +
    '\t<array>\n' +
    '\t\t<dict>\n' +
    '\t\t\t<key>action</key>\n' +
    '\t\t\t<dict>\n' +
    '\t\t\t\t<key>AMAccepts</key>\n' +
    '\t\t\t\t<dict>\n' +
    '\t\t\t\t\t<key>Container</key>\n' +
    '\t\t\t\t\t<string>List</string>\n' +
    '\t\t\t\t\t<key>Optional</key>\n' +
    '\t\t\t\t\t<true/>\n' +
    '\t\t\t\t\t<key>Types</key>\n' +
    '\t\t\t\t\t<array>\n' +
    '\t\t\t\t\t\t<string>com.apple.cocoa.string</string>\n' +
    '\t\t\t\t\t</array>\n' +
    '\t\t\t\t</dict>\n' +
    '\t\t\t\t<key>AMActionVersion</key>\n' +
    '\t\t\t\t<string>2.0.3</string>\n' +
    '\t\t\t\t<key>AMApplication</key>\n' +
    '\t\t\t\t<array>\n' +
    '\t\t\t\t\t<string>Automator</string>\n' +
    '\t\t\t\t</array>\n' +
    '\t\t\t\t<key>AMParameterProperties</key>\n' +
    '\t\t\t\t<dict>\n' +
    '\t\t\t\t\t<key>COMMAND_STRING</key>\n' +
    '\t\t\t\t\t<dict/>\n' +
    '\t\t\t\t\t<key>CheckedForUserDefaultShell</key>\n' +
    '\t\t\t\t\t<dict/>\n' +
    '\t\t\t\t\t<key>inputMethod</key>\n' +
    '\t\t\t\t\t<dict/>\n' +
    '\t\t\t\t\t<key>shell</key>\n' +
    '\t\t\t\t\t<dict/>\n' +
    '\t\t\t\t\t<key>source</key>\n' +
    '\t\t\t\t\t<dict/>\n' +
    '\t\t\t\t</dict>\n' +
    '\t\t\t\t<key>AMProvides</key>\n' +
    '\t\t\t\t<dict>\n' +
    '\t\t\t\t\t<key>Container</key>\n' +
    '\t\t\t\t\t<string>List</string>\n' +
    '\t\t\t\t\t<key>Types</key>\n' +
    '\t\t\t\t\t<array>\n' +
    '\t\t\t\t\t\t<string>com.apple.cocoa.string</string>\n' +
    '\t\t\t\t\t</array>\n' +
    '\t\t\t\t</dict>\n' +
    '\t\t\t\t<key>ActionBundlePath</key>\n' +
    '\t\t\t\t<string>/System/Library/Automator/Run Shell Script.action</string>\n' +
    '\t\t\t\t<key>ActionName</key>\n' +
    '\t\t\t\t<string>Run Shell Script</string>\n' +
    '\t\t\t\t<key>ActionParameters</key>\n' +
    '\t\t\t\t<dict>\n' +
    '\t\t\t\t\t<key>COMMAND_STRING</key>\n' +
    `\t\t\t\t\t<string>${escapedScript}</string>\n` +
    '\t\t\t\t\t<key>CheckedForUserDefaultShell</key>\n' +
    '\t\t\t\t\t<true/>\n' +
    '\t\t\t\t\t<key>inputMethod</key>\n' +
    '\t\t\t\t\t<integer>1</integer>\n' +
    '\t\t\t\t\t<key>shell</key>\n' +
    '\t\t\t\t\t<string>/bin/sh</string>\n' +
    '\t\t\t\t\t<key>source</key>\n' +
    '\t\t\t\t\t<string></string>\n' +
    '\t\t\t\t</dict>\n' +
    '\t\t\t\t<key>BundleIdentifier</key>\n' +
    '\t\t\t\t<string>com.apple.RunShellScript</string>\n' +
    '\t\t\t\t<key>CFBundleVersion</key>\n' +
    '\t\t\t\t<string>2.0.3</string>\n' +
    '\t\t\t\t<key>CanShowSelectedItemsWhenRun</key>\n' +
    '\t\t\t\t<false/>\n' +
    '\t\t\t\t<key>CanShowWhenRun</key>\n' +
    '\t\t\t\t<true/>\n' +
    '\t\t\t\t<key>Category</key>\n' +
    '\t\t\t\t<array>\n' +
    '\t\t\t\t\t<string>AMCategoryUtilities</string>\n' +
    '\t\t\t\t</array>\n' +
    '\t\t\t\t<key>Class Name</key>\n' +
    '\t\t\t\t<string>RunShellScriptAction</string>\n' +
    '\t\t\t\t<key>InputUUID</key>\n' +
    `\t\t\t\t<string>${inputUuid}</string>\n` +
    '\t\t\t\t<key>OutputUUID</key>\n' +
    `\t\t\t\t<string>${outputUuid}</string>\n` +
    '\t\t\t\t<key>UUID</key>\n' +
    `\t\t\t\t<string>${actionUuid}</string>\n` +
    '\t\t\t\t<key>UnlocalizedApplications</key>\n' +
    '\t\t\t\t<array>\n' +
    '\t\t\t\t\t<string>Automator</string>\n' +
    '\t\t\t\t</array>\n' +
    '\t\t\t</dict>\n' +
    '\t\t\t<key>isViewVisible</key>\n' +
    '\t\t\t<integer>1</integer>\n' +
    '\t\t</dict>\n' +
    '\t</array>\n' +
    '\t<key>connectors</key>\n' +
    '\t<dict/>\n' +
    '\t<key>workflowMetaData</key>\n' +
    '\t<dict>\n' +
    '\t\t<key>applicationBundleID</key>\n' +
    '\t\t<string>com.apple.finder</string>\n' +
    '\t\t<key>applicationBundleIDsByPath</key>\n' +
    '\t\t<dict>\n' +
    '\t\t\t<key>/System/Library/CoreServices/Finder.app</key>\n' +
    '\t\t\t<string>com.apple.finder</string>\n' +
    '\t\t</dict>\n' +
    '\t\t<key>applicationPath</key>\n' +
    '\t\t<string>/System/Library/CoreServices/Finder.app</string>\n' +
    '\t\t<key>applicationPaths</key>\n' +
    '\t\t<array>\n' +
    '\t\t\t<string>/System/Library/CoreServices/Finder.app</string>\n' +
    '\t\t</array>\n' +
    '\t\t<key>inputTypeIdentifier</key>\n' +
    `\t\t<string>${inputType}</string>\n` +
    '\t\t<key>outputTypeIdentifier</key>\n' +
    '\t\t<string>com.apple.Automator.nothing</string>\n' +
    '\t\t<key>presentationMode</key>\n' +
    '\t\t<integer>15</integer>\n' +
    '\t\t<key>processesInput</key>\n' +
    '\t\t<integer>0</integer>\n' +
    '\t\t<key>serviceApplicationBundleID</key>\n' +
    '\t\t<string>com.apple.finder</string>\n' +
    '\t\t<key>serviceApplicationPath</key>\n' +
    '\t\t<string>/System/Library/CoreServices/Finder.app</string>\n' +
    '\t\t<key>serviceInputTypeIdentifier</key>\n' +
    `\t\t<string>${inputType}</string>\n` +
    '\t\t<key>serviceOutputTypeIdentifier</key>\n' +
    '\t\t<string>com.apple.Automator.nothing</string>\n' +
    '\t\t<key>serviceProcessesInput</key>\n' +
    '\t\t<integer>0</integer>\n' +
    '\t\t<key>systemImageName</key>\n' +
    '\t\t<string>NSActionTemplate</string>\n' +
    '\t\t<key>useAutomaticInputType</key>\n' +
    '\t\t<integer>0</integer>\n' +
    '\t\t<key>workflowTypeIdentifier</key>\n' +
    '\t\t<string>com.apple.Automator.servicesMenu</string>\n' +
    '\t</dict>\n' +
    '</dict>\n' +
    '</plist>\n'
  );
}

export function windowsDoubleQuoteArg(value: string): string {
  // Win32 CommandLineToArgvW only treats backslashes as escapes immediately before '"' or end.
  let out = '"';
  let backslashes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const ch = value[i]!;
    if (ch === '\\') {
      backslashes += 1;
    } else if (ch === '"') {
      out += '\\'.repeat(backslashes * 2 + 1) + '"';
      backslashes = 0;
    } else {
      if (backslashes > 0) {
        out += '\\'.repeat(backslashes);
        backslashes = 0;
      }
      out += ch;
    }
  }
  if (backslashes > 0) {
    out += '\\'.repeat(backslashes * 2);
  }
  out += '"';
  return out;
}

export function windowsScriptFilename(id: string): string {
  return `${WINDOWS_KEY_PREFIX}${id}.ps1`;
}

export function renderWindowsPowershellScript(action: ValidatedMenuAction): string | null {
  switch (action.kind) {
    case 'new_file': {
      // Base64 isolates user strings from PowerShell 5.1 curly-quote parsing and expansion.
      const b64Base = encodeUtf8Base64(action.defaultName);
      const b64Ext = encodeUtf8Base64(action.extension);
      const b64Body = encodeUtf8Base64(action.template);
      return [
        WINDOWS_SCRIPT_OWNER_HEADER,
        'param([string]$Target)',
        'if ([string]::IsNullOrEmpty($Target)) { exit 0 }',
        "if ($Target.EndsWith('\\.')) { $Target = [System.IO.Path]::GetFullPath($Target) }",
        '$dir = if (Test-Path -LiteralPath $Target -PathType Container) { $Target } else { Split-Path -Parent $Target }',
        '$utf8 = [System.Text.UTF8Encoding]::new($false)',
        `$base = $utf8.GetString([System.Convert]::FromBase64String('${b64Base}'))`,
        `$ext = $utf8.GetString([System.Convert]::FromBase64String('${b64Ext}'))`,
        `$body = [System.Convert]::FromBase64String('${b64Body}')`,
        '$candidate = Join-Path -Path $dir -ChildPath ($base + $ext)',
        '$n = 1',
        'while (Test-Path -LiteralPath $candidate) {',
        "  $candidate = Join-Path -Path $dir -ChildPath ($base + ' ' + $n + $ext)",
        '  $n++',
        '}',
        '[System.IO.File]::WriteAllBytes($candidate, $body)',
        '',
      ].join('\r\n');
    }
    case 'copy_path':
      return [
        WINDOWS_SCRIPT_OWNER_HEADER,
        'param([string]$Target)',
        'if ([string]::IsNullOrEmpty($Target)) { exit 0 }',
        "if ($Target.EndsWith('\\.')) { $Target = [System.IO.Path]::GetFullPath($Target) }",
        'Set-Clipboard -Value $Target',
        '',
      ].join('\r\n');
    case 'open_with':
    case 'custom_command':
      return null;
  }
}

export function renderWindowsCommand(
  action: ValidatedMenuAction,
  isBackground: boolean,
  scriptPath: string | null | undefined,
): string {
  // Explorer expands %V on drive roots to "C:\", whose trailing backslash would escape '"'.
  // Passing "%V\." yields "C:\\." or "C:\dir\.", which GetFullPath normalizes safely.
  const argToken = isBackground ? '%V\\.' : '%1';
  switch (action.kind) {
    case 'new_file':
    case 'copy_path': {
      if (!scriptPath) {
        throw new Error(
          'Managed PowerShell script path is required for Windows context menu action.',
        );
      }
      const quotedScript = windowsDoubleQuoteArg(scriptPath);
      return `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -WindowStyle Hidden -File ${quotedScript} -Target "${argToken}"`;
    }
    case 'open_with':
      return `${windowsDoubleQuoteArg(action.appPath)} "${argToken}"`;
    case 'custom_command': {
      if (action.command.includes('\r') || action.command.includes('\n')) {
        throw new Error('Windows custom commands must be single-line (CR/LF is not supported).');
      }
      const placeholder = isBackground ? '%V' : '%1';
      const expanded = action.command.split('%1').join(placeholder);
      return `cmd.exe /s /c "${expanded}"`;
    }
  }
}

export function planWindowsRegistryOps(
  items: readonly ValidatedMenuItem[],
  scriptPaths: ReadonlyMap<string, string>,
): WindowsRegistryOp[] {
  const enabledItems = items.filter((item) => item.enabled);
  const displayNames = disambiguatedDisplayNames(enabledItems);
  const ops: WindowsRegistryOp[] = [];

  for (let i = 0; i < enabledItems.length; i += 1) {
    const item = enabledItems[i]!;
    const displayName = displayNames[i]!;
    const keyName = `${WINDOWS_KEY_PREFIX}${item.id}`;
    const scriptPath = scriptPaths.get(item.id.toLowerCase()) ?? null;
    for (const [parentSubkey, isBackground] of windowsScopeRoots(item.scope)) {
      const command = renderWindowsCommand(item.action, isBackground, scriptPath);
      ops.push({
        parentSubkey,
        keyName,
        fullSubkey: `${parentSubkey}\\${keyName}`,
        displayName,
        ownerMarker: OWNER_ID,
        order: item.order,
        command,
      });
    }
  }

  return ops;
}

export function windowsStaleKeysToRemove(
  parentSubkey: string,
  existingSubkeys: readonly (readonly [string, string | null])[],
  planned: readonly WindowsRegistryOp[],
): string[] {
  const desiredLower = new Set<string>();
  const parentLower = parentSubkey.toLowerCase();
  for (const op of planned) {
    if (op.parentSubkey.toLowerCase() === parentLower) {
      desiredLower.add(op.keyName.toLowerCase());
    }
  }
  const prefixLower = WINDOWS_KEY_PREFIX.toLowerCase();
  const stale: string[] = [];
  for (const [keyName, owner] of existingSubkeys) {
    const keyLower = keyName.toLowerCase();
    if (keyLower.startsWith(prefixLower) && owner === OWNER_ID && !desiredLower.has(keyLower)) {
      stale.push(keyName);
    }
  }
  return stale;
}
