import { mkdirSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { definition } from './definition.ts';
import { checkEnumsResolve, emitCppHeader } from './emit/cpp.ts';
import { emitLlmSchemas } from './emit/llm.ts';
import { emitMappingFixture } from './emit/mappingFixture.ts';
import { emitTsTypes } from './emit/ts.ts';
import { emitUiMetadata } from './emit/ui.ts';
import type { Definition } from './types.ts';

/** Every generated file, by name. */
export function generateAll(def: Definition): Record<string, string> {
  checkEnumsResolve(def);
  return {
    'patch_schema.h': emitCppHeader(def),
    'patch-types.ts': emitTsTypes(def),
    'ui-metadata.ts': emitUiMetadata(def),
    'llm-schemas.json': emitLlmSchemas(def),
    'mapping-fixture.txt': emitMappingFixture(def),
  };
}

export function writeGenerated(def: Definition, outDir: string): string[] {
  mkdirSync(outDir, { recursive: true });
  const files = generateAll(def);
  for (const [name, content] of Object.entries(files)) writeFileSync(join(outDir, name), content);
  return Object.keys(files);
}

if (import.meta.main) {
  const flag = process.argv.indexOf('--out');
  const outDir = resolve(flag >= 0 ? process.argv[flag + 1]! : 'schema/generated');
  const names = writeGenerated(definition, outDir);
  console.log(`generated ${names.join(', ')} in ${outDir}`);
}
