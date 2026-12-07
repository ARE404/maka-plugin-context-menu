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
  computed,
  effect,
  keymap,
  platform,
  Scroll,
  signal,
  Storage,
  Text,
  View,
  type JSX,
  type Signal,
} from 'nsh';
import { Input } from 'nsh/base';
import {
  MAX_CONTEXT_MENU_ITEMS,
  type ContextMenuListOutput,
  type ContextMenuSyncOutput,
  type ExternalContextMenuEntry,
  type MenuActionKind,
  type MenuScope,
} from './contract';
import { PanelIcon } from './icons';
import { localizedKeywords, tr } from './locales';
import {
  afterKeyword,
  appDisplayName,
  CONTEXT_MENU_PRESETS,
  draftFromItem,
  draftProblem,
  emptyDraft,
  generateItemId,
  itemFromDraft,
  matchQueryTerms,
  moveMenuItem,
  parseMenuItems,
  toHostInput,
  type ContextMenuDraft,
  type ContextMenuItem,
  type ContextMenuPreset,
} from './model';
import {
  ActionButton,
  C,
  captionTextStyle,
  fontSizes,
  fontWeights,
  IconButton,
  InlineCallout,
  lineWidth,
  PILL,
  QuickKeycap,
  radius,
  secondaryTextStyle,
  SegmentedButtons,
  ToggleChip,
} from './theme';

const STORAGE_KEY = 'maka.context-menu.items.v1';

interface UiHost {
  query(importName: string, method: string, input: unknown): Promise<unknown>;
  mutation(importName: string, method: string, input: unknown): Promise<{ reply: unknown }>;
}

interface QuickAction {
  icon: 'settings' | 'command';
  title: string;
  run(): void;
}

interface QuickItem {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly icon: 'command';
  readonly source: string;
  readonly action: string;
  readonly match: number;
  actions?(): Promise<readonly QuickAction[]>;
  run(): void;
}

interface QuickEntry {
  readonly id: string;
  readonly title: string;
  readonly detail?: string;
  readonly icon: 'command';
  readonly keywords: readonly string[];
  run?(): void;
}

interface QuickToolInput {
  openPanel(id: string): void;
  query(): string;
  report(reason: unknown): void;
  attach(handle: { items(): readonly QuickItem[]; entries(): readonly QuickEntry[] }): void;
}

interface QuickPanelInput {
  back(): void;
}

interface UiActivationContext {
  application: UiHost;
}

interface ContextMenuStore {
  readonly supported: Signal<boolean>;
  readonly hostPlatform: Signal<'macos' | 'windows' | 'linux'>;
  readonly items: Signal<readonly ContextMenuItem[] | null>;
  readonly external: Signal<readonly ExternalContextMenuEntry[]>;
  readonly installedApps: Signal<readonly string[]>;
  readonly syncing: Signal<boolean>;
  readonly refreshing: Signal<boolean>;
  readonly lastSync: Signal<ContextMenuSyncOutput | null>;
  readonly servicesDir: Signal<string>;
  readonly failure: Signal<string | null>;
  save(next: readonly ContextMenuItem[]): void;
  retrySync(): void;
  refreshHost(): void;
}

const keywords = () =>
  localizedKeywords(
    ['context', 'menu', 'right-click', 'finder', 'quick-action'],
    'launcher.keywords.context_menu',
  );

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function extractMutationValue(reply: unknown): unknown {
  const receipt = isRecord(reply) && isRecord(reply.receipt) ? reply.receipt : null;
  if (receipt?.kind === 'unavailable' && typeof receipt.diagnostic === 'string') {
    throw new Error(receipt.diagnostic);
  }
  const outcome =
    receipt?.kind === 'recorded' && isRecord(receipt.outcome) ? receipt.outcome : null;
  if (outcome?.kind !== 'returned') {
    throw new Error(
      `No returned result for operation (${String(outcome?.kind ?? receipt?.kind ?? 'missing receipt')})`,
    );
  }
  const result = outcome.result;
  if (!isRecord(result)) {
    throw new Error('Invalid operation result');
  }
  if (result.kind === 'failure' && typeof result.diagnostic === 'string') {
    throw new Error(result.diagnostic);
  }
  if (result.kind !== 'success') {
    throw new Error(`Invalid operation result kind: ${String(result.kind)}`);
  }
  return result.value;
}

function formatError(reason: unknown, fallbackKey: string): string {
  if (reason instanceof Error && reason.message.trim()) {
    return reason.message;
  }
  if (typeof reason === 'string' && reason.trim()) {
    return reason;
  }
  return tr(fallbackKey);
}

function scopeLabel(scope: MenuScope): string {
  switch (scope) {
    case 'files':
      return tr('Files');
    case 'folders':
      return tr('Folders');
    case 'all':
      return tr('All items');
  }
}

function actionLabel(kind: MenuActionKind): string {
  switch (kind) {
    case 'new_file':
      return tr('New file');
    case 'open_with':
      return tr('Open with app');
    case 'copy_path':
      return tr('Copy path');
    case 'custom_command':
      return tr('Custom command');
  }
}

function itemSummary(item: ContextMenuItem): string {
  const scope = scopeLabel(item.scope);
  switch (item.actionKind) {
    case 'new_file': {
      const filename = `${item.defaultName || 'Untitled'}${item.extension || ''}`;
      return `${scope} · ${tr('New file')} (${filename})`;
    }
    case 'open_with':
      return `${scope} · ${tr('Open with app')} (${appDisplayName(item.appPath ?? '')})`;
    case 'copy_path':
      return `${scope} · ${tr('Copy path')}`;
    case 'custom_command':
      return `${scope} · ${tr('Custom command')}`;
  }
}

function createStore(host: UiHost): ContextMenuStore {
  const initialOs = platform.os === 'windows' ? 'windows' : platform.os === 'macos' ? 'macos' : 'linux';
  const supported = signal(initialOs === 'macos' || initialOs === 'windows');
  const hostPlatform = signal<'macos' | 'windows' | 'linux'>(initialOs);
  const items = signal<readonly ContextMenuItem[] | null>(null);
  const external = signal<readonly ExternalContextMenuEntry[]>([]);
  const installedApps = signal<readonly string[]>([]);
  const syncing = signal(false);
  const refreshing = signal(false);
  const lastSync = signal<ContextMenuSyncOutput | null>(null);
  const servicesDir = signal('');
  const failure = signal<string | null>(null);

  let inFlight = 0;
  let queue: Promise<void> = Promise.resolve();

  const loadItems = () => {
    failure.set(null);
    Storage.getItem(STORAGE_KEY).then(
      (stored) => {
        try {
          items.set(parseMenuItems(stored));
        } catch (reason) {
          failure.set(formatError(reason, 'Could not sync context menu actions.'));
        }
      },
      (reason) => failure.set(formatError(reason, 'Could not sync context menu actions.')),
    );
  };

  const refreshHost = () => {
    refreshing.set(true);
    host
      .query('contextMenu', 'list', {})
      .then((raw) => {
        const res = raw as ContextMenuListOutput;
        supported.set(Boolean(res.supported));
        hostPlatform.set(res.platform);
        servicesDir.set(res.servicesDir || '');
        external.set(Array.isArray(res.external) ? res.external : []);
        installedApps.set(Array.isArray(res.installedApps) ? res.installedApps : []);
      })
      .catch((reason) => {
        failure.set(formatError(reason, 'Could not sync context menu actions.'));
      })
      .finally(() => {
        refreshing.set(false);
      });
  };

  const enqueueSync = (next: readonly ContextMenuItem[], persist: boolean) => {
    if (!supported()) return;
    inFlight += 1;
    syncing.set(true);
    failure.set(null);
    const serialized = JSON.stringify(next);
    queue = queue
      .then(async () => {
        if (persist) {
          await Storage.setItem(STORAGE_KEY, serialized);
        }
        const response = await host.mutation('contextMenu', 'sync', {
          items: toHostInput(next),
        });
        const result = extractMutationValue(response.reply) as ContextMenuSyncOutput;
        lastSync.set(result);
        servicesDir.set(result.servicesDir || servicesDir());
      })
      .catch((reason) => {
        failure.set(formatError(reason, 'Could not sync context menu actions.'));
      })
      .finally(() => {
        inFlight -= 1;
        syncing.set(inFlight > 0);
      });
  };

  loadItems();
  refreshHost();

  return {
    supported,
    hostPlatform,
    items,
    external,
    installedApps,
    syncing,
    refreshing,
    lastSync,
    servicesDir,
    failure,
    save(next) {
      if (!supported()) return;
      items.set(next);
      enqueueSync(next, true);
    },
    retrySync() {
      const current = items();
      if (current === null) {
        loadItems();
        refreshHost();
        return;
      }
      enqueueSync(current, false);
    },
    refreshHost,
  };
}

function ContextMenuTool(props: { input: QuickToolInput; store: ContextMenuStore }) {
  const { input, store } = props;
  effect(() => {
    const err = store.failure();
    if (err !== null) input.report(err);
  });

  const items = computed<readonly QuickItem[]>(() => {
    const query = input.query();
    const list = store.items() ?? [];
    const results: QuickItem[] = [];
    const kws = keywords();

    if (query.trim().length > 0) {
      const editorScore = matchQueryTerms(query, [tr('Context Menu'), tr('Edit Context Menu'), ...kws]);
      if (editorScore !== null) {
        results.push({
          id: 'open-editor',
          title: tr('Edit Context Menu'),
          detail: tr('Add, toggle, reorder and remove system right-click actions'),
          icon: 'command',
          source: tr('Context Menu'),
          action: tr('Open'),
          match: editorScore,
          run: () => input.openPanel('panel'),
        });
      }
    }

    const stripped = afterKeyword(query, kws);
    const itemQuery = stripped === null ? query : stripped;
    if (store.supported() && (itemQuery.trim().length > 0 || stripped !== null)) {
      for (const item of list) {
        const score = matchQueryTerms(itemQuery, [item.name, itemSummary(item)]);
        if (score === null) continue;
        results.push({
          id: `toggle:${item.id}`,
          title: item.name,
          detail: `${item.enabled ? tr('Enabled') : tr('Disabled')} · ${itemSummary(item)}`,
          icon: 'command',
          source: tr('Context Menu'),
          action: item.enabled ? tr('Disable') : tr('Enable'),
          match: score + 1,
          actions: async () => [
            {
              icon: 'settings',
              title: tr('Edit Context Menu'),
              run: () => input.openPanel('panel'),
            },
          ],
          run: () => {
            store.save(
              (store.items() ?? []).map((other) =>
                other.id === item.id ? { ...other, enabled: !other.enabled } : other,
              ),
            );
          },
        });
      }
    }

    return results;
  });

  input.attach({
    items,
    entries: () => [
      {
        id: 'manage',
        title: tr('Context Menu'),
        detail: tr('Add, toggle, reorder and remove system right-click actions'),
        icon: 'command',
        keywords: keywords(),
        run: () => input.openPanel('panel'),
      },
    ],
  });
  return null;
}

const inputBoxStyle = () => ({
  height: 30,
  paddingHorizontal: 10,
  borderRadius: radius(6),
  backgroundColor: C.floating,
  borderWidth: lineWidth(),
  borderColor: C.line,
  fontSize: fontSizes.secondary,
  color: C.text,
  placeholderColor: C.muted,
});

function FieldLabel(props: { label: string }) {
  return (
    <Text
      style={{
        fontSize: fontSizes.caption,
        lineHeight: 15,
        fontWeight: fontWeights.medium,
        color: C.muted,
      }}
    >
      {props.label}
    </Text>
  );
}

function ContextMenuPanel(props: { store: ContextMenuStore; back(): void }) {
  const { store } = props;
  const draft = signal<ContextMenuDraft | null>(null);
  const armed = signal<string | null>(null);

  effect(() => {
    store.refreshHost();
  });

  const items = () => store.items() ?? [];
  const atLimit = () => items().length >= MAX_CONTEXT_MENU_ITEMS;
  const problem = () => {
    const current = draft();
    return current ? draftProblem(current, store.hostPlatform()) : null;
  };

  const editDraft = (patch: Partial<ContextMenuDraft>) => {
    const current = draft();
    if (!current) return;
    draft.set({ ...current, ...patch });
  };

  const saveDraft = () => {
    const current = draft();
    if (!current || problem() !== null || store.syncing()) return;
    const existing = items();
    if (current.id === null && existing.length >= MAX_CONTEXT_MENU_ITEMS) return;
    const id = current.id ?? generateItemId();
    const nextItem = itemFromDraft(current, id);
    store.save(
      current.id === null
        ? [...existing, nextItem]
        : existing.map((other) => (other.id === current.id ? nextItem : other)),
    );
    draft.set(null);
  };

  const toggleItem = (id: string) => {
    store.save(
      items().map((item) => (item.id === id ? { ...item, enabled: !item.enabled } : item)),
    );
  };

  const moveItem = (id: string, direction: 'up' | 'down') => {
    store.save(moveMenuItem(items(), id, direction));
  };

  const removeItem = (id: string) => {
    if (armed() !== id) {
      armed.set(id);
      return;
    }
    armed.set(null);
    if (draft()?.id === id) draft.set(null);
    store.save(items().filter((item) => item.id !== id));
  };

  const addPreset = (preset: ContextMenuPreset) => {
    if (!store.supported() || atLimit() || store.syncing()) return;
    const id = generateItemId();
    const appPath = store.hostPlatform() === 'windows' ? preset.winAppPath : preset.macAppPath;
    const nextItem: ContextMenuItem = {
      id,
      name: tr(preset.nameKey),
      enabled: true,
      scope: preset.scope,
      actionKind: preset.actionKind,
      defaultName: preset.defaultName,
      extension: preset.extension,
      template: preset.template,
      appPath,
    };
    store.save([...items(), nextItem]);
  };

  const scopeChoices = () => [
    { value: 'all', label: tr('All items') },
    { value: 'files', label: tr('Files') },
    { value: 'folders', label: tr('Folders') },
  ];

  const actionChoices = () => [
    { value: 'new_file', label: tr('New file') },
    { value: 'open_with', label: tr('Open with app') },
    { value: 'copy_path', label: tr('Copy path') },
    { value: 'custom_command', label: tr('Custom command') },
  ];

  const platformLede = () => {
    const os = store.hostPlatform();
    if (os === 'windows') {
      return tr(
        'Actions are synced to Windows Explorer right-click menus under HKCU\\Software\\Classes. Maka only manages its own entries and never modifies other applications.',
      );
    }
    if (os === 'macos') {
      return tr(
        'Actions appear in Finder right-click → Quick Actions (~/Library/Services); Finder controls their display order. Maka only manages its own workflows and never modifies or removes third-party Quick Actions.',
      );
    }
    return tr('System context menu customization is available on macOS and Windows.');
  };

  const handleKeyDown = keymap({
    Escape: () => {
      if (draft() !== null) {
        draft.set(null);
        return;
      }
      if (armed() !== null) {
        armed.set(null);
        return;
      }
      props.back();
    },
  });

  return (
    <View
      onKeyDown={handleKeyDown}
      style={{
        flexDirection: 'column',
        backgroundColor: C.panel,
        minWidth: 0,
      }}
    >
      {/* Header bar */}
      <View
        style={{
          height: 48,
          paddingHorizontal: 12,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          borderBottomWidth: lineWidth(),
          borderBottomColor: C.lineSoft,
        }}
      >
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, minWidth: 0, flex: 1 }}>
          <IconButton
            icon="back"
            label={tr('Back')}
            tooltip={tr('Back')}
            compact
            onPress={() => props.back()}
          />
          <PanelIcon name="command" size={16} color={C.accent} />
          <Text
            style={{
              fontSize: fontSizes.body,
              lineHeight: 20,
              fontWeight: fontWeights.semibold,
              color: C.text,
              numberOfLines: 1,
            }}
          >
            {tr('Context Menu')}
          </Text>
          <View
            style={{
              paddingHorizontal: 7,
              paddingVertical: 2,
              borderRadius: radius(PILL),
              backgroundColor: C.card,
              borderWidth: lineWidth(),
              borderColor: C.lineSoft,
            }}
          >
            <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
              {`${items().filter((i) => i.enabled).length}/${items().length}`}
            </Text>
          </View>
        </View>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, flexShrink: 0 }}>
          <IconButton
            icon="refresh"
            label={tr('Refresh')}
            tooltip={tr('Refresh')}
            compact
            disabled={store.refreshing()}
            onPress={() => store.refreshHost()}
          />
          <If when={store.supported()}>
            <ActionButton
              icon="plus"
              tone="primary"
              label={tr('Add action')}
              disabled={store.items() === null || atLimit()}
              onPress={() => {
                armed.set(null);
                draft.set(emptyDraft());
              }}
            />
          </If>
        </View>
      </View>

      {/* Scrollable content */}
      <Scroll
        style={{
          height: 360,
          minHeight: 0,
        }}
        contentContainerStyle={{
          padding: 12,
          gap: 12,
        }}
      >
        <Text style={{ ...captionTextStyle, color: C.muted }}>{platformLede()}</Text>

        <If when={store.failure() !== null}>
          <InlineCallout
            tone="danger"
            message={store.failure() ?? tr('Could not sync context menu actions.')}
            actionLabel={tr('Retry')}
            onAction={() => store.retrySync()}
          />
        </If>

        <If when={store.supported()}>
          {/* Quick presets */}
          <View
            style={{
              padding: 10,
              borderRadius: radius(8),
              backgroundColor: C.card,
              borderWidth: lineWidth(),
              borderColor: C.lineSoft,
              gap: 8,
            }}
          >
            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: fontSizes.small,
                  fontWeight: fontWeights.semibold,
                  color: C.text,
                }}
              >
                {tr('Quick presets')}
              </Text>
              <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
                {tr('Add common right-click actions with one click and customize them anytime.')}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6 }}>
              <Each of={CONTEXT_MENU_PRESETS} key={(preset: ContextMenuPreset) => preset.key}>
                {(preset) => (
                  <ActionButton
                    icon="plus"
                    label={tr(preset().labelKey)}
                    disabled={store.items() === null || store.syncing() || atLimit()}
                    onPress={() => addPreset(preset())}
                  />
                )}
              </Each>
            </View>
          </View>

          {/* Inline add/edit form */}
          <If when={draft() !== null}>
            <View
              style={{
                padding: 12,
                borderRadius: radius(8),
                backgroundColor: C.card,
                borderWidth: lineWidth(),
                borderColor: C.accent,
                gap: 10,
              }}
            >
              <View style={{ gap: 4 }}>
                <FieldLabel label={tr('Name')} />
                <Input
                  autoFocus
                  value={draft()!.name}
                  placeholder={tr('New Markdown file')}
                  style={inputBoxStyle()}
                  onChangeText={(name: string) => editDraft({ name })}
                />
              </View>

              <View style={{ gap: 4 }}>
                <FieldLabel label={tr('Applies to')} />
                <SegmentedButtons
                  value={draft()!.scope}
                  choices={scopeChoices()}
                  onChange={(scope) => editDraft({ scope: scope as MenuScope })}
                />
              </View>

              <View style={{ gap: 4 }}>
                <FieldLabel label={tr('Action')} />
                <SegmentedButtons
                  value={draft()!.actionKind}
                  choices={actionChoices()}
                  onChange={(kind) => editDraft({ actionKind: kind as MenuActionKind })}
                />
              </View>

              <If when={draft()!.actionKind === 'new_file'}>
                <View style={{ flexDirection: 'row', gap: 8 }}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <FieldLabel label={tr('Default file name')} />
                    <Input
                      value={draft()!.defaultName}
                      placeholder="Untitled"
                      style={inputBoxStyle()}
                      onChangeText={(defaultName: string) => editDraft({ defaultName })}
                    />
                  </View>
                  <View style={{ width: 120, gap: 4 }}>
                    <FieldLabel label={tr('File extension')} />
                    <Input
                      value={draft()!.extension}
                      placeholder=".md"
                      style={inputBoxStyle()}
                      onChangeText={(extension: string) => editDraft({ extension })}
                    />
                  </View>
                </View>
                <View style={{ gap: 4 }}>
                  <FieldLabel label={tr('Template content')} />
                  <Input
                    multiline
                    value={draft()!.template}
                    placeholder="# Untitled"
                    style={{ ...inputBoxStyle(), height: 64, paddingVertical: 6 }}
                    onChangeText={(template: string) => editDraft({ template })}
                  />
                </View>
              </If>

              <If when={draft()!.actionKind === 'open_with'}>
                <If when={store.installedApps().length > 0}>
                  <View style={{ gap: 4 }}>
                    <FieldLabel label={tr('Installed applications')} />
                    <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 5 }}>
                      <Each
                        of={store.installedApps().slice(0, 12)}
                        key={(app: string) => app}
                      >
                        {(app) => (
                          <ActionButton
                            label={appDisplayName(app())}
                            tone={draft()!.appPath === app() ? 'primary' : 'default'}
                            onPress={() =>
                              editDraft({
                                appPath: app(),
                                name: draft()!.name.trim()
                                  ? draft()!.name
                                  : tr('Open in {app}', { app: appDisplayName(app()) }),
                              })
                            }
                          />
                        )}
                      </Each>
                    </View>
                  </View>
                </If>
                <View style={{ gap: 4 }}>
                  <FieldLabel label={tr('Application path or name')} />
                  <Input
                    value={draft()!.appPath}
                    placeholder={
                      store.hostPlatform() === 'windows'
                        ? 'C:\\Program Files\\Microsoft VS Code\\Code.exe'
                        : '/Applications/Visual Studio Code.app'
                    }
                    style={inputBoxStyle()}
                    onChangeText={(appPath: string) => editDraft({ appPath })}
                  />
                </View>
              </If>

              <If when={draft()!.actionKind === 'copy_path'}>
                <Text style={{ ...captionTextStyle, color: C.muted }}>
                  {tr('Copies the selected file or folder paths to the clipboard.')}
                </Text>
              </If>

              <If when={draft()!.actionKind === 'custom_command'}>
                <View style={{ gap: 4 }}>
                  <FieldLabel label={tr('Shell command')} />
                  <Input
                    multiline={store.hostPlatform() !== 'windows'}
                    value={draft()!.command}
                    placeholder={
                      store.hostPlatform() === 'windows' ? 'code "%1"' : 'open -a Terminal "$1"'
                    }
                    style={
                      store.hostPlatform() === 'windows'
                        ? inputBoxStyle()
                        : { ...inputBoxStyle(), height: 56, paddingVertical: 6 }
                    }
                    onChangeText={(command: string) => editDraft({ command })}
                  />
                </View>
                <InlineCallout
                  tone="warning"
                  message={
                    store.hostPlatform() === 'windows'
                      ? tr(
                          'Custom commands execute directly via cmd.exe with %1 as the selected path. Review commands carefully before enabling.',
                        )
                      : tr(
                          'Custom commands execute directly in /bin/sh with selected paths in "$@". Review commands carefully before enabling.',
                        )
                  }
                />
              </If>

              <View
                style={{
                  flexDirection: 'row',
                  alignItems: 'center',
                  justifyContent: 'space-between',
                  gap: 8,
                  paddingTop: 2,
                }}
              >
                <Text
                  style={{
                    flex: 1,
                    minWidth: 0,
                    fontSize: fontSizes.caption,
                    color: C.danger,
                  }}
                >
                  {problem() !== null ? tr(problem()!) : ''}
                </Text>
                <View style={{ flexDirection: 'row', gap: 6, flexShrink: 0 }}>
                  <ActionButton
                    tone="quiet"
                    label={tr('Cancel')}
                    onPress={() => draft.set(null)}
                  />
                  <ActionButton
                    tone="primary"
                    label={tr('Save')}
                    disabled={problem() !== null || store.syncing()}
                    onPress={saveDraft}
                  />
                </View>
              </View>
            </View>
          </If>

          {/* Menu items list */}
          <View style={{ gap: 6 }}>
            <Text
              style={{
                fontSize: fontSizes.small,
                fontWeight: fontWeights.semibold,
                color: C.text,
              }}
            >
              {tr('Menu items')}
            </Text>

            <If when={items().length === 0}>
              <View
                style={{
                  padding: 14,
                  borderRadius: radius(8),
                  backgroundColor: C.card,
                  borderWidth: lineWidth(),
                  borderColor: C.lineSoft,
                }}
              >
                <Text style={{ ...secondaryTextStyle, color: C.muted }}>
                  {tr('Nothing here yet')}
                </Text>
              </View>
            </If>

            <Each of={items()} key={(item: ContextMenuItem) => item.id}>
              {(item) => {
                const index = () => items().findIndex((other) => other.id === item().id);
                return (
                  <View
                    style={{
                      paddingHorizontal: 10,
                      paddingVertical: 8,
                      borderRadius: radius(8),
                      backgroundColor: C.card,
                      borderWidth: lineWidth(),
                      borderColor: C.lineSoft,
                      flexDirection: 'row',
                      alignItems: 'center',
                      justifyContent: 'space-between',
                      gap: 8,
                    }}
                  >
                    <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
                      <Text
                        style={{
                          fontSize: fontSizes.secondary,
                          fontWeight: fontWeights.medium,
                          color: item().enabled ? C.text : C.muted,
                          numberOfLines: 1,
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {item().name}
                      </Text>
                      <Text
                        style={{
                          fontSize: fontSizes.caption,
                          color: C.muted,
                          numberOfLines: 1,
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {itemSummary(item())}
                      </Text>
                    </View>
                    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}>
                      <ToggleChip
                        accessibilityLabel={item().name}
                        checked={item().enabled}
                        label={item().enabled ? tr('Enabled') : tr('Disabled')}
                        disabled={store.syncing()}
                        onChange={() => toggleItem(item().id)}
                      />
                      <IconButton
                        icon="up"
                        label={tr('Move up')}
                        tooltip={tr('Move up')}
                        compact
                        disabled={index() <= 0 || store.syncing()}
                        onPress={() => moveItem(item().id, 'up')}
                      />
                      <IconButton
                        icon="down"
                        label={tr('Move down')}
                        tooltip={tr('Move down')}
                        compact
                        disabled={index() < 0 || index() >= items().length - 1 || store.syncing()}
                        onPress={() => moveItem(item().id, 'down')}
                      />
                      <IconButton
                        icon="edit"
                        label={tr('Edit')}
                        tooltip={tr('Edit')}
                        compact
                        onPress={() => {
                          armed.set(null);
                          draft.set(draftFromItem(item()));
                        }}
                      />
                      <If
                        when={armed() === item().id}
                        else={
                          <IconButton
                            icon="trash"
                            label={tr('Delete')}
                            tooltip={tr('Delete')}
                            compact
                            disabled={store.syncing()}
                            onPress={() => removeItem(item().id)}
                          />
                        }
                      >
                        <ActionButton
                          tone="danger"
                          label={tr('Confirm delete')}
                          disabled={store.syncing()}
                          onPress={() => removeItem(item().id)}
                        />
                      </If>
                    </View>
                  </View>
                );
              }}
            </Each>
          </View>

          {/* Read-only external third-party actions */}
          <View style={{ gap: 6 }}>
            <View style={{ gap: 2 }}>
              <Text
                style={{
                  fontSize: fontSizes.small,
                  fontWeight: fontWeights.semibold,
                  color: C.text,
                }}
              >
                {tr('Other system actions')}
              </Text>
              <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
                {tr(
                  'Read-only list of existing third-party items. Maka never modifies or removes them.',
                )}
              </Text>
            </View>
            <If when={store.external().length === 0}>
              <View
                style={{
                  paddingHorizontal: 10,
                  paddingVertical: 8,
                  borderRadius: radius(8),
                  backgroundColor: C.card,
                  borderWidth: lineWidth(),
                  borderColor: C.lineSoft,
                }}
              >
                <Text style={{ fontSize: fontSizes.caption, color: C.muted }}>
                  {tr('No third-party items found')}
                </Text>
              </View>
            </If>
            <Each of={store.external()} key={(entry: ExternalContextMenuEntry) => entry.path}>
              {(entry) => (
                <View
                  style={{
                    paddingHorizontal: 10,
                    paddingVertical: 7,
                    borderRadius: radius(8),
                    backgroundColor: C.card,
                    borderWidth: lineWidth(),
                    borderColor: C.lineSoft,
                    gap: 1,
                  }}
                >
                  <Text
                    style={{
                      fontSize: fontSizes.small,
                      color: C.secondary,
                      numberOfLines: 1,
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {entry().name}
                  </Text>
                  <Text
                    style={{
                      fontSize: fontSizes.caption,
                      color: C.muted,
                      numberOfLines: 1,
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {entry().path}
                  </Text>
                </View>
              )}
            </Each>
          </View>
        </If>
      </Scroll>

      {/* Footer */}
      <View
        style={{
          height: 36,
          paddingHorizontal: 14,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: 8,
          backgroundColor: C.chrome,
          borderTopWidth: lineWidth(),
          borderTopColor: C.lineSoft,
        }}
      >
        <Text
          style={{
            flex: 1,
            minWidth: 0,
            fontSize: fontSizes.small,
            color: C.muted,
            numberOfLines: 1,
            textOverflow: 'ellipsis',
          }}
        >
          {store.lastSync() !== null
            ? tr('Synced {count} active actions to {location}.', {
                count: store.lastSync()!.syncedCount,
                location: store.lastSync()!.servicesDir,
              })
            : store.servicesDir() || tr('Context Menu')}
        </Text>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4, flexShrink: 0 }}>
          <Text style={{ fontSize: fontSizes.small, color: C.muted }}>{tr('Back')}</Text>
          <QuickKeycap label="Esc" />
        </View>
      </View>
    </View>
  );
}

export function activate(context: UiActivationContext) {
  const store = createStore(context.application);
  return {
    exports: {
      tool: {
        kind: 'view',
        contract: 'maka.quick-launcher.tool',
        render: ({ input }: { input: QuickToolInput }): JSX.Element => (
          <ContextMenuTool input={input} store={store} />
        ),
      },
      panel: {
        kind: 'view',
        contract: 'maka.quick-launcher.panel',
        render: ({ input }: { input: QuickPanelInput }): JSX.Element => (
          <ContextMenuPanel store={store} back={input.back} />
        ),
      },
    },
  };
}
