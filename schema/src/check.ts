import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { checkDocAgainstDefinition } from './docCheck.ts';
import { definition } from './definition.ts';

// `pnpm check:schema`: docs/patch-schema.md and the machine-readable definition must agree.
const docPath = fileURLToPath(new URL('../../docs/patch-schema.md', import.meta.url));
const problems = checkDocAgainstDefinition(readFileSync(docPath, 'utf8'), definition);
if (problems.length > 0) {
  for (const p of problems) console.error(`docs/patch-schema.md: ${p}`);
  process.exit(1);
}
console.log('docs/patch-schema.md agrees with the schema definition');
