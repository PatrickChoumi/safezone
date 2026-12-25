#!/usr/bin/env node
// Regenerate src/data/scriptTemplates.ts from src/data/scripts/*.sh.
// The .sh files are the source of truth and are analyzed directly by ShellCheck;
// this module embeds them in the TypeScript bundle for the web console & tests.
//
// Usage:
//   node scripts/sync-scripts.mjs           # rewrite scriptTemplates.ts
//   node scripts/sync-scripts.mjs --check   # fail if scriptTemplates.ts is stale
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const scriptsDir = path.join(rootDir, 'src/data/scripts');
const outFile = path.join(rootDir, 'src/data/scriptTemplates.ts');

const files = fs
  .readdirSync(scriptsDir)
  .filter((f) => f.endsWith('.sh'))
  .sort();

let out = `// AUTO-GENERATED FILE — do not edit by hand.
// Source of truth: src/data/scripts/*.sh (analyzed directly by ShellCheck).
// Regenerate with: npm run sync:scripts

export const SCRIPT_TEMPLATES: Record<string, string> = {
`;
for (const file of files) {
  const content = fs.readFileSync(path.join(scriptsDir, file), 'utf8');
  out += `  ${JSON.stringify(file)}: ${JSON.stringify(content)},\n`;
}
out += '};\n';

if (process.argv.includes('--check')) {
  const current = fs.existsSync(outFile) ? fs.readFileSync(outFile, 'utf8') : '';
  if (current !== out) {
    console.error(
      `${path.relative(rootDir, outFile)} is out of sync with src/data/scripts/*.sh; run npm run sync:scripts`
    );
    process.exit(1);
  }
  console.log(`script templates in sync (${files.length} files)`);
} else {
  fs.writeFileSync(outFile, out);
  console.log(`wrote ${path.relative(rootDir, outFile)} (${files.length} files)`);
}
