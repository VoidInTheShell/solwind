// Zero-dependency production build: concatenate ES modules in import order,
// strip import/export statements, emit a single IIFE bundle plus CSS and HTML.
// This keeps the backend minimal and avoids any npm runtime/build dependency.
import { readFileSync, writeFileSync, mkdirSync, rmSync, readdirSync, statSync } from 'node:fs';
import { resolve, dirname, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = resolve(dirname(fileURLToPath(import.meta.url)));
const src = resolve(root, 'src');
const out = resolve(root, 'dist');

const seen = new Set();
const importRe = /^\s*import\s+(?:[\w${},\s*]+\s+from\s+)?['"]([^'"]+)['"]\s*;?\s*$/gm;

function load(file) {
  if (seen.has(file)) return '';
  seen.add(file);
  let code = readFileSync(file, 'utf8');
  const deps = [];
  code = code.replace(importRe, (m, spec) => {
    if (spec.startsWith('.')) {
      const dep = resolve(dirname(file), spec.endsWith('.js') ? spec : spec + '.js');
      deps.push(dep);
    } else {
      throw new Error(`bare import not allowed in zero-dep build: ${spec} (in ${relative(src, file)})`);
    }
    return '';
  });
  let result = deps.map(load).join('\n');
  // strip export keywords; top-level names stay declared in the shared scope
  code = code
    .replace(/^export\s+default\s+/gm, '')
    .replace(/^export\s+(const|let|var|function|class|async\s+function)\s+/gm, '$1 ')
    .replace(/^export\s*\{[^}]*\}\s*;?\s*$/gm, '');
  result += `\n/* ---- ${relative(src, file)} ---- */\n` + code + '\n';
  return result;
}

rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const bundle = `"use strict";\n(function(){\n${load(resolve(src, 'main.js'))}\n})();\n`;
writeFileSync(resolve(out, 'app.js'), bundle);

let css = '';
for (const f of ['base.css', 'components.css', 'views.css']) {
  css += readFileSync(resolve(src, 'styles', f), 'utf8') + '\n';
}
writeFileSync(resolve(out, 'app.css'), css);
writeFileSync(resolve(out, 'index.html'), readFileSync(resolve(src, 'index.html'), 'utf8'));

const bytes = statSync(resolve(out, 'app.js')).size + statSync(resolve(out, 'app.css')).size;
console.log(`webui build ok: ${seen.size} modules, dist bytes=${bytes}`);
