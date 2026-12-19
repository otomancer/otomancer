// The curator's commands (docs/factory-patches.md, Production):
//   pnpm factory:add --slot N --from <patch.json> --slug <slug> [--force]   make a factory file from a chosen Variation
//   pnpm factory:check [--no-render]                                         validate the whole set, report the missing slots
//   pnpm factory:sync                                                        rewrite the bundle in web/src/factory/factory.ts
// `factory:check` exits 1 until all 24 slots and Init pass: it is NOT part of CI (pnpm build), which only requires that
// what exists is valid and bundled.
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { add, check, formatReport, sync } from './curate.ts';
import type { Locations } from './curate.ts';

const at: Locations = {
  content: fileURLToPath(new URL('../../content', import.meta.url)),
  bundle: fileURLToPath(new URL('../../web/src/factory/factory.ts', import.meta.url)),
};
const USAGE = `usage:
  pnpm factory:add --slot N --from PATCH.json --slug SLUG [--force]
  pnpm factory:check [--no-render]
  pnpm factory:sync
`;

const [command, ...rest] = process.argv.slice(2);
try {
  if (command === 'add') {
    const { values } = parseArgs({ args: rest, options: { slot: { type: 'string' }, from: { type: 'string' }, slug: { type: 'string' }, force: { type: 'boolean', default: false } } });
    if (!values.slot || !values.from || !values.slug) throw new Error('add needs --slot, --from and --slug');
    const result = add(at, { slot: Number(values.slot), from: values.from, slug: values.slug, force: values.force });
    if (!result.ok) {
      console.error(`not added:\n${result.problems.map((p) => `  - ${p}`).join('\n')}`);
      process.exit(1);
    }
    console.log(`slot ${values.slot} written to ${result.file}, levelled to ${result.lufs?.toFixed(2)} LUFS with voice.level; slug "${values.slug}" recorded (frozen on release).`);
  } else if (command === 'check') {
    const { values } = parseArgs({ args: rest, options: { 'no-render': { type: 'boolean', default: false } } });
    const report = check(at, values['no-render'] ? null : undefined);
    console.log(formatReport(report));
    process.exit(report.ok ? 0 : 1);
  } else if (command === 'sync') {
    parseArgs({ args: rest, options: {} });
    sync(at);
    console.log('web/src/factory/factory.ts is in step with content/factory.');
  } else {
    process.stderr.write(USAGE);
    process.exit(2);
  }
} catch (e) {
  process.stderr.write(`${(e as Error).message}\n${USAGE}`);
  process.exit(2);
}
