#!/usr/bin/env node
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

import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const makaCli = process.env.MAKA_CLI || 'maka';

const manifest = JSON.parse(readFileSync(join(root, 'maka.extension.json'), 'utf8'));
assert.equal(manifest.schemaVersion, 1);
assert.equal(manifest.id, 'maka.context-menu');
assert.equal(manifest.application.host.implementation.kind, 'javascript');
assert.equal(manifest.application.host.implementation.module, 'host.js');
assert.equal(manifest.application.ui.module, 'ui.js');
assert.equal(manifest.application.ui.contributions.tool.contract, 'maka.quick-launcher.tool');
assert.equal(manifest.application.ui.contributions.panel.contract, 'maka.quick-launcher.panel');

const expectedLocales = [
  'zh-CN',
  'zh-TW',
  'zh-HK',
  'ja',
  'ko',
  'es',
  'fr',
  'de',
  'pt-BR',
  'ru',
  'it',
];
for (const loc of expectedLocales) {
  assert.ok(manifest.localizations[loc]?.displayName, `missing displayName for ${loc}`);
  assert.ok(manifest.localizations[loc]?.description, `missing description for ${loc}`);
}

// Verify staged host.js has zero imports and exports activate + contextMenuService with exact contract.
const hostPath = join(root, 'dist', 'stage', 'host.js');
const hostSrc = readFileSync(hostPath, 'utf8');
assert.ok(!/^\s*import\s/m.test(hostSrc), 'host.js must not contain static imports');

const hostMod = await import(pathToFileURL(hostPath).href);
assert.equal(typeof hostMod.activate, 'function');
assert.equal(typeof hostMod.close, 'function');
assert.equal(typeof hostMod.contextMenuService?.list, 'function');
assert.equal(typeof hostMod.contextMenuService?.sync, 'function');
assert.equal(typeof hostMod.contextMenuService?.remove, 'function');

const activated = hostMod.activate();
assert.deepEqual(
  activated.contextMenu.contract,
  manifest.application.host.exports.contextMenu.contract,
);
assert.deepEqual(
  activated.contextMenu.contract,
  manifest.application.ui.imports.contextMenu.contract,
);
assert.deepEqual(activated.contextMenu.service, ['contextMenuService']);

// Verify ui.js exists and is non-empty.
const uiPath = join(root, 'dist', 'stage', 'ui.js');
assert.ok(statSync(uiPath).size > 1000, 'ui.js bundle looks unexpectedly small');

// Verify plugin.maka-plugin passes maka application inspect-package.
const pluginPath = join(root, 'dist', 'plugin.maka-plugin');
assert.ok(statSync(pluginPath).size > 1000, 'plugin.maka-plugin looks unexpectedly small');
const inspectOut = execFileSync(
  makaCli,
  ['application', 'inspect-package', '--package', pluginPath],
  { cwd: root, encoding: 'utf8' },
);
assert.ok(inspectOut.includes('maka.context-menu'), 'inspect-package output missing package id');
console.log('Bundle check passed:', inspectOut.trim());
