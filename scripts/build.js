#!/usr/bin/env node
// 產生 backend/Code.gs（core.js + gas.js）與 assets/core.js（示範模式用）
'use strict';
const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const core = read('backend/src/core.js');
const gas = read('backend/src/gas.js');

const header = (src) =>
  '// ⚠️ 自動產生的檔案，請勿直接修改（do not edit, built from ' + src + '）\n' +
  '// 修改 backend/src/ 後執行 ./dev.sh build\n';

fs.writeFileSync(path.join(root, 'backend/Code.gs'), header('backend/src') + core + '\n' + gas);
fs.writeFileSync(path.join(root, 'assets/core.js'), header('backend/src/core.js') + core);
console.log('build: backend/Code.gs, assets/core.js');
