import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOCALE_CATALOGS,
  SUPPORTED_LOCALES,
  localizedKeywords,
  normalizeLocale,
  tr,
} from '../src/locales.ts';
import {
  afterKeyword,
  appDisplayName,
  draftProblem,
  emptyDraft,
  itemFromDraft,
  moveMenuItem,
  parseMenuItems,
} from '../src/model.ts';

test('all 12 locales are complete, non-empty, and normalize aliases accurately', () => {
  assert.equal(SUPPORTED_LOCALES.length, 12);
  const enKeys = Object.keys(LOCALE_CATALOGS.en);
  assert.ok(enKeys.length >= 65);

  for (const loc of SUPPORTED_LOCALES) {
    const dict = LOCALE_CATALOGS[loc];
    for (const key of enKeys) {
      assert.equal(typeof dict[key], 'string', `missing ${loc}:${key}`);
      assert.ok(dict[key]!.trim().length > 0, `empty ${loc}:${key}`);
    }
  }

  assert.equal(normalizeLocale('zh_HK'), 'zh-HK');
  assert.equal(normalizeLocale('zh-MO'), 'zh-HK');
  assert.equal(normalizeLocale('zh-Hant'), 'zh-TW');
  assert.equal(normalizeLocale('zh-Hans'), 'zh-CN');
  assert.equal(normalizeLocale('pt-PT'), 'pt-BR');
  assert.equal(normalizeLocale('ja-JP'), 'ja');
  assert.equal(normalizeLocale('unknown-XX'), 'en');

  assert.equal(tr('Context Menu', undefined, 'zh-CN'), '右键菜单');
  assert.equal(tr('Context Menu', undefined, 'zh-HK'), '右鍵選單');
  assert.equal(tr('Context Menu', undefined, 'zh-TW'), '右鍵功能表');
  assert.equal(
    tr('Synced {count} active actions to {location}.', { count: 2, location: '/tmp' }, 'en'),
    'Synced 2 active actions to /tmp.',
  );

  const kw = localizedKeywords(['context'], 'launcher.keywords.context_menu', 'zh-CN');
  assert.ok(kw.includes('context'));
  assert.ok(kw.some((k) => k.includes('右键')));
});

test('model helpers parse, reorder, validate drafts, and extract app display names', () => {
  const parsed = parseMenuItems(
    JSON.stringify([
      { id: 'a1', name: 'First', enabled: true, scope: 'all', actionKind: 'copy_path' },
      { id: '../bad', name: 'Bad', enabled: true, scope: 'all', actionKind: 'copy_path' },
      { id: 'A1', name: 'DupCase', enabled: true, scope: 'all', actionKind: 'copy_path' },
      { id: 'b2', name: 'Second', enabled: false, scope: 'folders', actionKind: 'new_file', extension: '.md' },
    ]),
  );
  assert.deepEqual(
    parsed.map((i) => i.id),
    ['a1', 'b2'],
  );

  const moved = moveMenuItem(parsed, 'b2', 'up');
  assert.deepEqual(
    moved.map((i) => i.id),
    ['b2', 'a1'],
  );

  assert.equal(appDisplayName('/Applications/Visual Studio Code.app'), 'Visual Studio Code');
  assert.equal(appDisplayName('C:\\Program Files\\VSCode\\Code.exe'), 'Code.exe');

  const d = emptyDraft();
  assert.equal(draftProblem(d, 'macos'), 'Enter a menu item name.');
  assert.equal(
    draftProblem({ ...d, name: 'Test', actionKind: 'custom_command', command: 'a\nb' }, 'windows'),
    'Windows custom commands must be a single line.',
  );
  assert.equal(
    draftProblem({ ...d, name: 'Test', actionKind: 'custom_command', command: 'a\nb' }, 'macos'),
    null,
  );

  const item = itemFromDraft({ ...d, name: 'Note', extension: 'txt', defaultName: 'Draft' }, 'n1');
  assert.equal(item.extension, '.txt');
  assert.equal(afterKeyword('context copy', ['context', 'menu']), 'copy');
});
