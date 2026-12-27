import { SCRIPT_TEMPLATES } from './scriptTemplates';
import {
  EXTRA_TUNNEL_BINARIES,
  MANAGED_BLOCKLIST_FILES,
  MANAGED_IMMUTABLE_FILES,
  MANAGED_IMMUTABLE_FILES_WITH_HOSTS,
  MANAGED_OPENSNITCH_FILES,
  MANAGED_POLICY_ENTRIES,
  MANAGED_POLICY_FILES,
  MANAGED_SNAPSHOT_STATIC_PATHS,
  MANAGED_TOP_LEVEL_PATHS,
  UNMANAGED_BROWSER_BINARIES,
  UNMANAGED_BROWSER_FLATPAKS,
} from './managedFiles';

const POSITIONAL = /@@SZ_(\d+)@@/g;

function shellWordList(paths: readonly string[], continuationIndent: string): string {
  return paths.join(` \\\n${continuationIndent}`);
}

function shellPolicyEntries(): string {
  return MANAGED_POLICY_ENTRIES.map((entry) => `"${entry.browser}|${entry.path}"`).join(
    ' \\\n    '
  );
}

const NAMED_PLACEHOLDERS: Record<string, string> = {
  '@@SZ_MANAGED_BLOCKLIST_FILES@@': MANAGED_BLOCKLIST_FILES.join(' '),
  '@@SZ_MANAGED_IMMUTABLE_FILES@@': shellWordList(MANAGED_IMMUTABLE_FILES, '             '),
  '@@SZ_MANAGED_IMMUTABLE_FILES_WITH_HOSTS@@': shellWordList(
    MANAGED_IMMUTABLE_FILES_WITH_HOSTS,
    '             '
  ),
  '@@SZ_MANAGED_POLICY_FILES@@': shellWordList(MANAGED_POLICY_FILES, '             '),
  '@@SZ_MANAGED_POLICY_ENTRIES@@': shellPolicyEntries(),
  '@@SZ_MANAGED_TOP_LEVEL_PATHS@@': shellWordList(MANAGED_TOP_LEVEL_PATHS, '             '),
  '@@SZ_MANAGED_OPENSNITCH_FILES@@': shellWordList(MANAGED_OPENSNITCH_FILES, '             '),
  '@@SZ_MANAGED_SNAPSHOT_STATIC_PATHS@@': `    ${shellWordList(
    MANAGED_SNAPSHOT_STATIC_PATHS,
    '    '
  )}`,
  '@@SZ_UNMANAGED_BROWSER_BINARIES@@': UNMANAGED_BROWSER_BINARIES.join(' '),
  '@@SZ_UNMANAGED_BROWSER_FLATPAKS@@': UNMANAGED_BROWSER_FLATPAKS.join(' '),
  '@@SZ_EXTRA_TUNNEL_BINARIES@@': EXTRA_TUNNEL_BINARIES.join(' '),
};

/**
 * Render a Bash script template stored in src/data/scripts/*.sh.
 * Positional placeholders @@SZ_0@@, @@SZ_1@@… are substituted from `values` in
 * a single pass so injected text is never re-scanned for placeholders.
 * Named @@SZ_MANAGED_*@@ placeholders come from the central managedFiles registry.
 */
export function renderScript(name: string, values: readonly unknown[]): string {
  const template = SCRIPT_TEMPLATES[name];
  if (template === undefined) {
    throw new Error(`Unknown script template: ${name}`);
  }
  let out = template.replace(POSITIONAL, (_match, idx: string) => {
    const i = Number(idx);
    if (!Number.isInteger(i) || i < 0 || i >= values.length) {
      throw new Error(`Missing value #${idx} for script ${name}`);
    }
    return String(values[i]);
  });
  for (const [token, value] of Object.entries(NAMED_PLACEHOLDERS)) {
    out = out.replaceAll(token, value);
  }
  if (/@@SZ_[A-Z0-9_]+@@/.test(out)) {
    throw new Error(`Unresolved placeholder in script ${name}`);
  }
  return out;
}
