import assert from 'node:assert/strict';
import test from 'node:test';
import { MAX_COMMAND_BYTES, MAX_CONTEXT_MENU_ITEMS, MAX_TEMPLATE_BYTES, OWNER_ID } from '../src/contract.ts';
import {
  assertMutationOperation,
  assertUserCaller,
  isOwnedWindowsScriptContent,
  isUserCaller,
  parseOwnedMetadataJson,
  validateId,
  validateItems,
} from '../src/guard.ts';

function sampleItem(overrides: Record<string, unknown> = {}) {
  return {
    id: 'item-1',
    name: 'Copy Path',
    enabled: true,
    scope: 'all',
    actionKind: 'copy_path',
    ...overrides,
  };
}

test('caller and mutation guards block agent, background, and browserLease callers', () => {
  assert.equal(isUserCaller({ source: { kind: 'native' } }), true);
  assert.equal(isUserCaller({ source: { kind: 'remote' } }), true);
  assert.equal(isUserCaller(undefined), true);
  assert.equal(isUserCaller({ source: { kind: 'agent' } }), false);
  assert.equal(isUserCaller({ source: { kind: 'background' } }), false);
  assert.equal(isUserCaller({ source: { kind: 'browserLease' } }), false);
  assert.equal(isUserCaller({ source: { kind: 'unknown' } }), false);

  assert.throws(() => assertUserCaller({ source: { kind: 'agent' } }), /context_menu_user_action_required/);
  assert.throws(() => assertUserCaller({ source: { kind: 'background' } }), /context_menu_user_action_required/);
  assert.throws(() => assertUserCaller({ source: { kind: 'browserLease' } }), /context_menu_user_action_required/);

  assert.throws(() => assertMutationOperation(undefined), /context_menu_mutation_required/);
  assert.throws(() => assertMutationOperation({ source: { kind: 'native' }, operation: null }), /context_menu_mutation_required/);
  assert.doesNotThrow(() => assertMutationOperation({ source: { kind: 'native' }, operation: { id: 'op-1' } }));
});

test('validateId and validateItems reject path traversal, illegal chars, reserved names, XML controls, and case-insensitive duplicates', () => {
  assert.throws(() => validateId('../escape'));
  assert.throws(() => validateId('has/slash'));
  assert.throws(() => validateId('has\\backslash'));
  assert.throws(() => validateId('has space'));
  assert.throws(() => validateId(''));
  assert.throws(() => validateId('a'.repeat(65)));
  assert.equal(validateId('valid_ID-01'), 'valid_ID-01');

  assert.throws(() => validateItems([sampleItem({ id: '../escape' })]));
  assert.throws(() => validateItems([sampleItem({ scope: 'unknown' })]));
  assert.throws(() => validateItems([sampleItem({ name: 'bad\nname' })]));
  assert.throws(() => validateItems([sampleItem({ name: 'x'.repeat(81) })]));

  // new_file filename / extension / reserved stems / XML control checks
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: '../evil' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'CON', extension: '.txt' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'nul ', extension: '.md' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'a<b' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'x'.repeat(201) })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'Notes', extension: '..' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'Notes', extension: '.md', template: 'has\x07bell' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'new_file', defaultName: 'Notes', extension: '.md', template: 'a'.repeat(MAX_TEMPLATE_BYTES + 1) })]));

  // Tab, LF, CR are valid XML 1.0 whitespace characters
  const validNewFile = validateItems([
    sampleItem({
      actionKind: 'new_file',
      defaultName: 'Notes',
      extension: 'md',
      template: 'tab\tnewline\ncr\r',
    }),
  ]);
  assert.equal(validNewFile[0]?.action.kind, 'new_file');
  if (validNewFile[0]?.action.kind === 'new_file') {
    assert.equal(validNewFile[0].action.extension, '.md');
  }

  // custom_command checks
  assert.throws(() => validateItems([sampleItem({ actionKind: 'custom_command', command: 'echo \x0b' })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'custom_command', command: 'x'.repeat(MAX_COMMAND_BYTES + 1) })]));
  assert.throws(() => validateItems([sampleItem({ actionKind: 'custom_command', command: '   ' })]));

  // Case-insensitive duplicate IDs
  assert.throws(() =>
    validateItems([
      sampleItem({ id: 'Same-ID', name: 'First' }),
      sampleItem({ id: 'same-id', name: 'Second' }),
    ]),
  );

  // Max items bound
  const tooMany = Array.from({ length: MAX_CONTEXT_MENU_ITEMS + 1 }, (_, i) =>
    sampleItem({ id: `item-${i}` }),
  );
  assert.throws(() => validateItems(tooMany));
});

test('ownership metadata and Windows script ownership verification enforce prefix and exact ID binding', () => {
  const validJson = JSON.stringify({
    owner: OWNER_ID,
    version: 1,
    id: 'new-md',
    name: 'New Markdown',
    order: 0,
  });
  assert.ok(parseOwnedMetadataJson(validJson, 'Maka-new-md.workflow'));
  assert.ok(parseOwnedMetadataJson(validJson, 'maka-NEW-MD.workflow'));

  // Renamed copy retaining Maka marker must NEVER be treated as Maka-owned
  assert.equal(parseOwnedMetadataJson(validJson, 'My Edited Copy.workflow'), null);
  assert.equal(parseOwnedMetadataJson(validJson, 'Maka-other.workflow'), null);

  // Wrong owner or traversal id
  assert.equal(
    parseOwnedMetadataJson(
      JSON.stringify({ owner: 'com.other.app', version: 1, id: 'new-md', name: 'X', order: 0 }),
      'Maka-new-md.workflow',
    ),
    null,
  );
  assert.equal(
    parseOwnedMetadataJson(
      JSON.stringify({ owner: OWNER_ID, version: 1, id: '../evil', name: 'X', order: 0 }),
      'Maka-../evil.workflow',
    ),
    null,
  );

  // Windows script ownership
  assert.equal(
    isOwnedWindowsScriptContent(
      'MakaCtx_new-md.ps1',
      '# maka-context-menu-owner: org.apache.maka.context-menu\r\nparam([string]$Target)\r\n',
    ),
    true,
  );
  assert.equal(
    isOwnedWindowsScriptContent(
      'UserScript.ps1',
      '# maka-context-menu-owner: org.apache.maka.context-menu\r\n',
    ),
    false,
  );
  assert.equal(
    isOwnedWindowsScriptContent('MakaCtx_spoof.ps1', 'Write-Host "not maka"'),
    false,
  );
});
