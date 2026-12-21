import { existsSync, mkdirSync, rmSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { definition } from './definition.ts';
import { checkEnumsResolve, emitCppHeader } from './emit/cpp.ts';
import { emitLlmSchemas } from './emit/llm.ts';
import { emitMessages } from './emit/messages.ts';
import type { Overlay } from './emit/messages.ts';
import { emitMappingFixture } from './emit/mappingFixture.ts';
import { emitTsTypes } from './emit/ts.ts';
import { emitUiMetadata } from './emit/ui.ts';
import { computeLayout } from './layout.ts';
import { checkLayoutHistory, recordLayout } from './layoutHistory.ts';
import type { LayoutHistory } from './layoutHistory.ts';
import type { Definition } from './types.ts';

const overlayDir = fileURLToPath(new URL('../i18n', import.meta.url));

/** The translation overlays of the parameter meanings and group names: `schema/i18n/<tag>.json`, by language tag. */
export function loadOverlays(dir: string = overlayDir): Record<string, Overlay> {
  if (!existsSync(dir)) return {};
  return Object.fromEntries(
    readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .sort()
      .map((f) => [f.slice(0, -'.json'.length), JSON.parse(readFileSync(join(dir, f), 'utf8')) as Overlay]),
  );
}

const historyPath = fileURLToPath(new URL('../layout-history.json', import.meta.url));

/** The recorded binary layouts of the released schemaVersions: `schema/layout-history.json` (committed, written by `pnpm generate`). */
export function loadLayoutHistory(path: string = historyPath): LayoutHistory {
  return existsSync(path) ? (JSON.parse(readFileSync(path, 'utf8')) as LayoutHistory) : { versions: {} };
}

/** One field per line, so a schema bump is a plain appended block in the diff. */
export function formatLayoutHistory(history: LayoutHistory): string {
  const versions = Object.entries(history.versions).map(([v, fields]) => `    ${JSON.stringify(v)}: [\n${fields.map((f) => `      ${JSON.stringify(f)}`).join(',\n')}\n    ]`);
  return `{\n  "versions": {\n${versions.join(',\n')}\n  }\n}\n`;
}

/** Throws unless the definition's binary layout only appends to the recorded ones (ADR 0003); returns the history with it recorded. */
export function checkedLayoutHistory(def: Definition, history: LayoutHistory): LayoutHistory {
  const layout = computeLayout(def);
  const problems = checkLayoutHistory(history, layout);
  if (problems.length > 0) throw new Error(`the binary Patch layout is append-only (docs/adr/0003):\n- ${problems.join('\n- ')}`);
  return recordLayout(history, layout);
}

/** Every generated file, by name (a name may carry a directory: the Paraglide message files of the editor's texts). */
export function generateAll(def: Definition, overlays: Readonly<Record<string, Overlay>> = loadOverlays(), history: LayoutHistory = loadLayoutHistory()): Record<string, string> {
  checkEnumsResolve(def);
  const recorded = checkedLayoutHistory(def, history);
  const messages = Object.fromEntries(Object.entries(emitMessages(def, overlays)).map(([tag, text]) => [`messages/${tag}.json`, text]));
  return {
    ...messages,
    'patch_schema.h': emitCppHeader(def, recorded),
    'patch-types.ts': emitTsTypes(def),
    'ui-metadata.ts': emitUiMetadata(def),
    'llm-schemas.json': emitLlmSchemas(def),
    'mapping-fixture.txt': emitMappingFixture(def),
  };
}

export function writeGenerated(def: Definition, outDir: string, overlays?: Readonly<Record<string, Overlay>>): string[] {
  mkdirSync(outDir, { recursive: true });
  const files = generateAll(def, overlays);
  rmSync(join(outDir, 'messages'), { recursive: true, force: true }); // a language whose overlay is gone leaves no stale file
  for (const [name, content] of Object.entries(files)) {
    mkdirSync(dirname(join(outDir, name)), { recursive: true });
    writeFileSync(join(outDir, name), content);
  }
  return Object.keys(files);
}

if (import.meta.main) {
  const flag = process.argv.indexOf('--out');
  const outDir = resolve(flag >= 0 ? process.argv[flag + 1]! : 'schema/generated');
  writeFileSync(historyPath, formatLayoutHistory(checkedLayoutHistory(definition, loadLayoutHistory())));
  const names = writeGenerated(definition, outDir);
  console.log(`generated ${names.join(', ')} in ${outDir}`);
}
