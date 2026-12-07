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
  MAX_ID_LEN,
  MAX_NAME_LEN,
  MAX_TEMPLATE_BYTES,
  OWNER_ID,
  WINDOWS_KEY_PREFIX,
  WINDOWS_SCRIPT_OWNER_HEADER,
  type ContextMenuItemInput,
  type MenuActionKind,
  type MenuScope,
  type OwnershipMetadata,
} from './contract.ts';

export interface HostObservation {
  source?: { kind?: string } | null;
  operation?: unknown | null;
}

export type ValidatedMenuAction =
  | {
      kind: 'new_file';
      defaultName: string;
      extension: string;
      template: string;
    }
  | {
      kind: 'open_with';
      appPath: string;
    }
  | {
      kind: 'copy_path';
    }
  | {
      kind: 'custom_command';
      command: string;
    };

export interface ValidatedMenuItem {
  id: string;
  name: string;
  enabled: boolean;
  scope: MenuScope;
  action: ValidatedMenuAction;
  order: number;
}

const ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const CONTROL_CHARS = /[\x00-\x1f\x7f-\x9f]/;
const ILLEGAL_XML_CONTROLS = /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]/;
const FORBIDDEN_FILENAME_CHARS = /[\\/:<>"|?*\x00-\x1f\x7f-\x9f]/;

const WINDOWS_RESERVED_STEMS = new Set([
  'CON',
  'PRN',
  'AUX',
  'NUL',
  'COM1',
  'COM2',
  'COM3',
  'COM4',
  'COM5',
  'COM6',
  'COM7',
  'COM8',
  'COM9',
  'LPT1',
  'LPT2',
  'LPT3',
  'LPT4',
  'LPT5',
  'LPT6',
  'LPT7',
  'LPT8',
  'LPT9',
]);

export function utf8ByteLength(value: string): number {
  let bytes = 0;
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code < 0x80) bytes += 1;
    else if (code < 0x800) bytes += 2;
    else if (code >= 0xd800 && code <= 0xdbff) {
      bytes += 4;
      i += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

export function isUserCaller(observation: HostObservation | null | undefined): boolean {
  const source = observation?.source;
  if (!source || typeof source !== 'object') {
    return true;
  }
  const kind = source.kind;
  return kind === 'native' || kind === 'remote';
}

export function assertUserCaller(observation: HostObservation | null | undefined): void {
  if (!isUserCaller(observation)) {
    throw new Error('context_menu_user_action_required');
  }
}

export function assertMutationOperation(observation: HostObservation | null | undefined): void {
  if (!observation || observation.operation == null) {
    throw new Error('context_menu_mutation_required');
  }
}

export function isWindowsReservedFilename(name: string): boolean {
  const stem = (name.split('.')[0] ?? name).replace(/ +$/, '').toUpperCase();
  return WINDOWS_RESERVED_STEMS.has(stem);
}

export function hasIllegalXmlControl(value: string): boolean {
  return ILLEGAL_XML_CONTROLS.test(value);
}

export function validateId(raw: unknown): string {
  if (typeof raw !== 'string') {
    throw new Error('Context menu item id must be a string.');
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_ID_LEN) {
    throw new Error('Context menu item id must be between 1 and 64 characters.');
  }
  if (!ID_PATTERN.test(trimmed)) {
    throw new Error(
      'Context menu item id may only contain ASCII letters, digits, hyphens, and underscores.',
    );
  }
  return trimmed;
}

export function validateSingleLine(raw: unknown, field: string, maxLen: number): string {
  if (typeof raw !== 'string') {
    throw new Error(`${field} must be a string.`);
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new Error(`${field} cannot be empty.`);
  }
  if ([...trimmed].length > maxLen) {
    throw new Error(`${field} exceeds maximum length of ${maxLen} characters.`);
  }
  if (CONTROL_CHARS.test(trimmed)) {
    throw new Error(`${field} cannot contain control characters.`);
  }
  return trimmed;
}

export function validateFilenameComponent(
  raw: string,
  field: string,
  allowEmpty: boolean,
): string {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    if (allowEmpty) return '';
    throw new Error(`${field} cannot be empty.`);
  }
  if (trimmed === '.' || trimmed === '..' || trimmed.endsWith('.')) {
    throw new Error(`${field} is not a valid filename component.`);
  }
  if (FORBIDDEN_FILENAME_CHARS.test(trimmed)) {
    throw new Error(`${field} contains forbidden path or filename characters.`);
  }
  return trimmed;
}

export function normalizeExtension(raw: string | null | undefined): string {
  if (raw == null) return '';
  const cleaned = validateFilenameComponent(raw, 'File extension', true);
  if (cleaned.length === 0) return '';
  const normalized = cleaned.startsWith('.') ? cleaned : `.${cleaned}`;
  if (normalized === '.' || normalized === '..' || normalized.includes('..')) {
    throw new Error('File extension is invalid.');
  }
  return normalized;
}

export function parseMenuScope(raw: unknown): MenuScope {
  if (raw === 'files' || raw === 'folders' || raw === 'all') {
    return raw;
  }
  throw new Error(`Unsupported context menu scope: ${String(raw)}`);
}

export function validateItems(inputs: unknown): ValidatedMenuItem[] {
  if (!Array.isArray(inputs)) {
    throw new Error('Context menu items must be an array.');
  }
  if (inputs.length > MAX_CONTEXT_MENU_ITEMS) {
    throw new Error(`At most ${MAX_CONTEXT_MENU_ITEMS} context menu items are supported.`);
  }

  const seenIds = new Set<string>();
  const out: ValidatedMenuItem[] = [];

  for (let index = 0; index < inputs.length; index += 1) {
    const raw = inputs[index];
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw new Error('Context menu item must be an object.');
    }
    const item = raw as Partial<ContextMenuItemInput>;
    const id = validateId(item.id);
    const idLower = id.toLowerCase();
    // Case-insensitive uniqueness prevents collisions on APFS/HFS+ and Windows Registry.
    if (seenIds.has(idLower)) {
      throw new Error(`Duplicate context menu item id: ${id}`);
    }
    seenIds.add(idLower);

    const name = validateSingleLine(item.name, 'Menu item name', MAX_NAME_LEN);
    const enabled = item.enabled !== false;
    const scope = parseMenuScope(item.scope);
    const actionKind = item.actionKind;

    let action: ValidatedMenuAction;
    if (actionKind === 'new_file') {
      const defaultNameRaw = typeof item.defaultName === 'string' ? item.defaultName : 'Untitled';
      const defaultName =
        defaultNameRaw.trim().length === 0
          ? 'Untitled'
          : validateFilenameComponent(defaultNameRaw, 'Default file name', false);
      const extension = normalizeExtension(
        typeof item.extension === 'string' ? item.extension : null,
      );
      const combined = `${defaultName}${extension}`;
      if (utf8ByteLength(combined) > MAX_FILENAME_BYTES) {
        throw new Error(`Default file name exceeds maximum length of ${MAX_FILENAME_BYTES} bytes.`);
      }
      if (isWindowsReservedFilename(combined)) {
        throw new Error(`Default file name '${defaultName}' is a reserved system device name.`);
      }
      const template = typeof item.template === 'string' ? item.template : '';
      if (utf8ByteLength(template) > MAX_TEMPLATE_BYTES) {
        throw new Error(`File template exceeds maximum size of ${MAX_TEMPLATE_BYTES} bytes.`);
      }
      if (hasIllegalXmlControl(template)) {
        throw new Error('File template contains invalid control characters.');
      }
      action = {
        kind: 'new_file',
        defaultName,
        extension,
        template,
      };
    } else if (actionKind === 'open_with') {
      if (typeof item.appPath !== 'string') {
        throw new Error('Application path is required for Open With action.');
      }
      const appPath = validateSingleLine(item.appPath, 'Application path', MAX_APP_PATH_LEN);
      action = { kind: 'open_with', appPath };
    } else if (actionKind === 'copy_path') {
      action = { kind: 'copy_path' };
    } else if (actionKind === 'custom_command') {
      if (typeof item.command !== 'string') {
        throw new Error('Shell command is required for Custom Command action.');
      }
      if (utf8ByteLength(item.command) > MAX_COMMAND_BYTES) {
        throw new Error(`Shell command exceeds maximum size of ${MAX_COMMAND_BYTES} bytes.`);
      }
      if (hasIllegalXmlControl(item.command)) {
        throw new Error('Shell command contains invalid control characters.');
      }
      const trimmed = item.command.trim();
      if (trimmed.length === 0) {
        throw new Error('Shell command cannot be empty.');
      }
      action = { kind: 'custom_command', command: trimmed };
    } else {
      throw new Error(`Unsupported context menu action kind: ${String(actionKind)}`);
    }

    out.push({
      id,
      name,
      enabled,
      scope,
      action,
      order: index,
    });
  }

  return out;
}

export function expectedWorkflowFilename(id: string): string {
  return `Maka-${id}.workflow`;
}

export function parseOwnedMetadataJson(
  rawJson: string,
  actualBundleFilename: string,
): OwnershipMetadata | null {
  try {
    const parsed = JSON.parse(rawJson) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return null;
    }
    if (parsed.owner !== OWNER_ID) {
      return null;
    }
    if (typeof parsed.id !== 'string' || !ID_PATTERN.test(parsed.id)) {
      return null;
    }
    if (typeof parsed.name !== 'string' || parsed.name.trim().length === 0) {
      return null;
    }
    const expectedName = expectedWorkflowFilename(parsed.id);
    if (actualBundleFilename.toLowerCase() !== expectedName.toLowerCase()) {
      return null;
    }
    const order =
      typeof parsed.order === 'number' && Number.isInteger(parsed.order) && parsed.order >= 0
        ? parsed.order
        : 0;
    const scope: MenuScope | undefined =
      parsed.scope === 'all' || parsed.scope === 'files' || parsed.scope === 'folders'
        ? parsed.scope
        : undefined;
    const actionKind: MenuActionKind | undefined =
      parsed.actionKind === 'new_file' ||
      parsed.actionKind === 'open_with' ||
      parsed.actionKind === 'copy_path' ||
      parsed.actionKind === 'custom_command'
        ? parsed.actionKind
        : undefined;
    return {
      owner: OWNER_ID,
      version: typeof parsed.version === 'number' ? parsed.version : 1,
      id: parsed.id,
      name: parsed.name,
      order,
      ...(scope ? { scope } : {}),
      ...(actionKind ? { actionKind } : {}),
    };
  } catch {
    return null;
  }
}

export function isOwnedWindowsScriptContent(filename: string, content: string): boolean {
  const lower = filename.toLowerCase();
  if (!lower.startsWith(WINDOWS_KEY_PREFIX.toLowerCase()) || !lower.endsWith('.ps1')) {
    return false;
  }
  return content.startsWith(WINDOWS_SCRIPT_OWNER_HEADER);
}

export function isSafeDirectChildName(name: string): boolean {
  if (!name || name === '.' || name === '..') return false;
  if (name.includes('/') || name.includes('\\') || CONTROL_CHARS.test(name)) return false;
  return true;
}
