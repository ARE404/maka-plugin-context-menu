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

import { execFileSync } from 'node:child_process';
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const makaCli = process.env.MAKA_CLI || 'maka';

function stripLocalImports(code) {
  return code
    .replace(/^import\s+[\s\S]*?\s+from\s+['"]\.\/[^'"]+['"];?\s*$/gm, '')
    .replace(/^import\s+['"]\.\/[^'"]+['"];?\s*$/gm, '');
}

function stripExports(code) {
  return code.replace(/^export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}

function bundleHost() {
  const internalFiles = ['src/contract.ts', 'src/guard.ts', 'src/render.ts'];
  const entryFile = 'src/host.ts';
  const chunks = [
    '// Auto-generated single-file JS Host bundle for maka.context-menu',
    '// Licensed under the Apache License, Version 2.0',
    '',
  ];

  for (const rel of internalFiles) {
    const raw = readFileSync(join(root, rel), 'utf8');
    const js = stripTypeScriptTypes(raw, { mode: 'strip' });
    const cleaned = stripExports(stripLocalImports(js)).trim();
    chunks.push(`// --- ${rel} ---`, cleaned, '');
  }

  const entryRaw = readFileSync(join(root, entryFile), 'utf8');
  const entryJs = stripTypeScriptTypes(entryRaw, { mode: 'strip' });
  const entryCleaned = stripLocalImports(entryJs).trim();
  chunks.push(`// --- ${entryFile} ---`, entryCleaned, '');

  const bundled = chunks.join('\n');
  if (/^\s*import\s/m.test(bundled)) {
    throw new Error('Bundled host.js must not contain any import statements');
  }
  return bundled;
}

const work = mkdtempSync(join(tmpdir(), 'maka-context-menu-build-'));
try {
  const stageDir = join(root, 'dist', 'stage');
  mkdirSync(stageDir, { recursive: true });

  // 1. Build single-file host.js
  const hostBundle = bundleHost();
  const hostPath = join(stageDir, 'host.js');
  writeFileSync(hostPath, hostBundle, 'utf8');

  // Syntax-check host.js with Node
  execFileSync(process.execPath, ['--check', hostPath], { stdio: 'inherit' });

  // 2. Build UI bundle via maka application build-ui
  const uiOutDir = join(work, 'ui');
  execFileSync(
    makaCli,
    ['application', 'build-ui', '--entry', join(root, 'src', 'ui.tsx'), '--output', uiOutDir],
    { cwd: root, stdio: 'inherit' },
  );
  copyFileSync(join(uiOutDir, 'bundle.js'), join(stageDir, 'ui.js'));
  copyFileSync(join(root, 'maka.extension.json'), join(stageDir, 'maka.extension.json'));

  // 3. Validate staged package with maka application inspect-package
  execFileSync(makaCli, ['application', 'inspect-package', '--package', stageDir], {
    cwd: root,
    stdio: 'inherit',
  });

  // 4. Export immutable plugin.maka-plugin archive
  const tmpPlugin = join(work, 'plugin.maka-plugin');
  execFileSync(
    makaCli,
    ['application', 'export-package', '--package', stageDir, '--output', tmpPlugin],
    { cwd: root, stdio: 'inherit' },
  );

  const outPlugin = join(root, 'dist', 'plugin.maka-plugin');
  rmSync(outPlugin, { force: true });
  try {
    renameSync(tmpPlugin, outPlugin);
  } catch {
    copyFileSync(tmpPlugin, outPlugin);
    rmSync(tmpPlugin, { force: true });
  }

  const size = statSync(outPlugin).size;
  console.log(`Built ${outPlugin} (${size} bytes)`);
} finally {
  rmSync(work, { recursive: true, force: true });
}
