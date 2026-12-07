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
  MAX_APP_PATH_LEN,
  MAX_COMMAND_BYTES,
  MAX_CONTEXT_MENU_ITEMS,
  MAX_FILENAME_BYTES,
  MAX_NAME_LEN,
  MAX_TEMPLATE_BYTES,
  type ContextMenuItemInput,
  type MenuActionKind,
  type MenuScope,
} from './contract.ts';
import { hasIllegalXmlControl, isWindowsReservedFilename, utf8ByteLength } from './guard.ts';

export type ContextMenuItem = {
  readonly id: string;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope: MenuScope;
  readonly actionKind: MenuActionKind;
  readonly defaultName?: string;
  readonly extension?: string;
  readonly template?: string;
  readonly appPath?: string;
  readonly command?: string;
};

export type ContextMenuDraft = {
  readonly id: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly scope: MenuScope;
  readonly actionKind: MenuActionKind;
  readonly defaultName: string;
  readonly extension: string;
  readonly template: string;
  readonly appPath: string;
  readonly command: string;
};

export type ContextMenuPreset = {
  readonly key: string;
  readonly labelKey: string;
  readonly nameKey: string;
  readonly scope: MenuScope;
  readonly actionKind: MenuActionKind;
  readonly defaultName?: string;
  readonly extension?: string;
  readonly template?: string;
  readonly macAppPath?: string;
  readonly winAppPath?: string;
};

export const CONTEXT_MENU_PRESETS: readonly ContextMenuPreset[] = [
  {
    key: 'new-markdown',
    labelKey: 'New Markdown file',
    nameKey: 'New Markdown file',
    scope: 'folders',
    actionKind: 'new_file',
    defaultName: 'Untitled',
    extension: '.md',
    template: '# Untitled\n\n',
  },
  {
    key: 'new-text',
    labelKey: 'New text file',
    nameKey: 'New text file',
    scope: 'folders',
    actionKind: 'new_file',
    defaultName: 'Untitled',
    extension: '.txt',
    template: '',
  },
  {
    key: 'copy-path',
    labelKey: 'Copy path',
    nameKey: 'Copy path',
    scope: 'all',
    actionKind: 'copy_path',
  },
  {
    key: 'open-terminal',
    labelKey: 'Open in Terminal',
    nameKey: 'Open in Terminal',
    scope: 'folders',
    actionKind: 'open_with',
    macAppPath: '/System/Applications/Utilities/Terminal.app',
    winAppPath: 'wt.exe',
  },
  {
    key: 'open-vscode',
    labelKey: 'Open in VS Code',
    nameKey: 'Open in VS Code',
    scope: 'all',
    actionKind: 'open_with',
    macAppPath: '/Applications/Visual Studio Code.app',
    winAppPath: 'code',
  },
];

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const FORBIDDEN_FILENAME_CHARS = /[\\/:<>"|?*\x00-\x1f\x7f-\x9f]/;
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;

export function createMenuItemId(rawUuid: string): string {
  return rawUuid.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 32) || 'item';
}

export function generateItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return createMenuItemId(crypto.randomUUID());
  }
  return createMenuItemId(`${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`);
}

export function isMenuScope(value: unknown): value is MenuScope {
  return value === 'all' || value === 'files' || value === 'folders';
}

export function isMenuActionKind(value: unknown): value is MenuActionKind {
  return (
    value === 'new_file' ||
    value === 'open_with' ||
    value === 'copy_path' ||
    value === 'custom_command'
  );
}

export function parseMenuItems(stored: string | null): readonly ContextMenuItem[] {
  if (stored === null) return [];
  const parsed: unknown = JSON.parse(stored);
  if (!Array.isArray(parsed)) throw new Error('Context menu configuration is not a list.');
  const seen = new Set<string>();
  const items: ContextMenuItem[] = [];
  for (const raw of parsed) {
    if (!raw || typeof raw !== 'object') continue;
    const entry = raw as Partial<Record<keyof ContextMenuItem, unknown>>;
    if (
      typeof entry.id !== 'string' ||
      !ID_PATTERN.test(entry.id) ||
      seen.has(entry.id.toLowerCase()) ||
      typeof entry.name !== 'string' ||
      !entry.name.trim() ||
      !isMenuScope(entry.scope) ||
      !isMenuActionKind(entry.actionKind)
    ) {
      continue;
    }
    seen.add(entry.id.toLowerCase());
    items.push({
      id: entry.id,
      name: entry.name.trim(),
      enabled: entry.enabled !== false,
      scope: entry.scope,
      actionKind: entry.actionKind,
      defaultName: typeof entry.defaultName === 'string' ? entry.defaultName : undefined,
      extension: typeof entry.extension === 'string' ? entry.extension : undefined,
      template: typeof entry.template === 'string' ? entry.template : undefined,
      appPath: typeof entry.appPath === 'string' ? entry.appPath : undefined,
      command: typeof entry.command === 'string' ? entry.command : undefined,
    });
    if (items.length >= MAX_CONTEXT_MENU_ITEMS) break;
  }
  return items;
}

export function moveMenuItem(
  items: readonly ContextMenuItem[],
  id: string,
  direction: 'up' | 'down',
): readonly ContextMenuItem[] {
  const index = items.findIndex((item) => item.id === id);
  if (index < 0) return items;
  const target = direction === 'up' ? index - 1 : index + 1;
  if (target < 0 || target >= items.length) return items;
  const next = [...items];
  const [moved] = next.splice(index, 1);
  next.splice(target, 0, moved!);
  return next;
}

export function toHostInput(items: readonly ContextMenuItem[]): ContextMenuItemInput[] {
  return items.map((item) => ({
    id: item.id,
    name: item.name,
    enabled: item.enabled,
    scope: item.scope,
    actionKind: item.actionKind,
    extension: item.extension ?? null,
    defaultName: item.defaultName ?? null,
    template: item.template ?? null,
    appPath: item.appPath ?? null,
    command: item.command ?? null,
  }));
}

export function emptyDraft(): ContextMenuDraft {
  return {
    id: null,
    name: '',
    enabled: true,
    scope: 'all',
    actionKind: 'new_file',
    defaultName: 'Untitled',
    extension: '.md',
    template: '',
    appPath: '',
    command: '',
  };
}

export function draftFromItem(item: ContextMenuItem): ContextMenuDraft {
  return {
    id: item.id,
    name: item.name,
    enabled: item.enabled,
    scope: item.scope,
    actionKind: item.actionKind,
    defaultName: item.defaultName ?? 'Untitled',
    extension: item.extension ?? '',
    template: item.template ?? '',
    appPath: item.appPath ?? '',
    command: item.command ?? '',
  };
}

export function itemFromDraft(draft: ContextMenuDraft, id: string): ContextMenuItem {
  const name = draft.name.trim();
  switch (draft.actionKind) {
    case 'new_file': {
      const ext = draft.extension.trim();
      return {
        id,
        name,
        enabled: draft.enabled,
        scope: draft.scope,
        actionKind: 'new_file',
        defaultName: draft.defaultName.trim() || 'Untitled',
        extension: ext ? (ext.startsWith('.') ? ext : `.${ext}`) : '',
        template: draft.template,
      };
    }
    case 'open_with':
      return {
        id,
        name,
        enabled: draft.enabled,
        scope: draft.scope,
        actionKind: 'open_with',
        appPath: draft.appPath.trim(),
      };
    case 'copy_path':
      return {
        id,
        name,
        enabled: draft.enabled,
        scope: draft.scope,
        actionKind: 'copy_path',
      };
    case 'custom_command':
      return {
        id,
        name,
        enabled: draft.enabled,
        scope: draft.scope,
        actionKind: 'custom_command',
        command: draft.command.trim(),
      };
  }
}

export function draftProblem(draft: ContextMenuDraft, os: string): string | null {
  const name = draft.name.trim();
  if (!name) return 'Enter a menu item name.';
  if ([...name].length > MAX_NAME_LEN || CONTROL_CHARS.test(name)) {
    return 'Menu item name is invalid.';
  }
  switch (draft.actionKind) {
    case 'new_file': {
      const base = draft.defaultName.trim() || 'Untitled';
      if (
        base === '.' ||
        base === '..' ||
        base.endsWith('.') ||
        FORBIDDEN_FILENAME_CHARS.test(base)
      ) {
        return 'Default file name contains invalid characters.';
      }
      const extRaw = draft.extension.trim();
      if (
        extRaw &&
        (extRaw === '.' ||
          extRaw === '..' ||
          extRaw.endsWith('.') ||
          extRaw.includes('..') ||
          FORBIDDEN_FILENAME_CHARS.test(extRaw))
      ) {
        return 'File extension is invalid.';
      }
      const normalizedExt = extRaw ? (extRaw.startsWith('.') ? extRaw : `.${extRaw}`) : '';
      const combined = `${base}${normalizedExt}`;
      if (utf8ByteLength(combined) > MAX_FILENAME_BYTES) {
        return 'Default file name is too long.';
      }
      if (isWindowsReservedFilename(combined)) {
        return 'Default file name uses a reserved system name.';
      }
      if (utf8ByteLength(draft.template) > MAX_TEMPLATE_BYTES) {
        return 'Template content is too large.';
      }
      if (hasIllegalXmlControl(draft.template)) {
        return 'Template content contains invalid control characters.';
      }
      return null;
    }
    case 'open_with': {
      const appPath = draft.appPath.trim();
      if (!appPath) return 'Choose or enter an application.';
      if (appPath.length > MAX_APP_PATH_LEN || CONTROL_CHARS.test(appPath)) {
        return 'Application path is invalid.';
      }
      return null;
    }
    case 'copy_path':
      return null;
    case 'custom_command': {
      const cmd = draft.command.trim();
      if (!cmd) return 'Enter a shell command.';
      if (utf8ByteLength(cmd) > MAX_COMMAND_BYTES) return 'Shell command is too long.';
      if (hasIllegalXmlControl(cmd)) {
        return 'Shell command contains invalid control characters.';
      }
      if (os === 'windows' && /[\r\n]/.test(cmd)) {
        return 'Windows custom commands must be a single line.';
      }
      return null;
    }
  }
}

export function appDisplayName(appPath: string): string {
  const trimmed = appPath.trim();
  const base = trimmed.slice(Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\')) + 1);
  return base.endsWith('.app') ? base.slice(0, -4) : base || trimmed;
}

export function afterKeyword(query: string, keywords: readonly string[]): string | null {
  const trimmed = query.trimStart();
  const lower = trimmed.toLowerCase();
  for (const kw of keywords) {
    const k = kw.trim().toLowerCase();
    if (!k) continue;
    if (lower === k) return '';
    if (lower.startsWith(k) && /\s/.test(trimmed[k.length] ?? '')) {
      return trimmed.slice(k.length).trimStart();
    }
  }
  return null;
}

export function matchQueryTerms(query: string, terms: readonly string[]): number | null {
  const q = query.trim().toLowerCase();
  if (!q) return 0;
  let best: number | null = null;
  for (const raw of terms) {
    const t = raw.toLowerCase();
    if (!t) continue;
    let score: number | null = null;
    if (t === q) score = 0;
    else if (t.startsWith(q)) score = 1;
    else if (t.includes(q)) score = 2;
    if (score !== null && (best === null || score < best)) {
      best = score;
    }
  }
  return best;
}
