// `pnpm check:factory-i18n`: the factory overlays against the factory files (part of `pnpm check:i18n`).
import { checkFactoryOverlays, loadFactoryInputs } from './lib/factoryOverlays.ts';

const inputs = loadFactoryInputs();
const problems = checkFactoryOverlays(inputs);
if (problems.length > 0) {
  for (const p of problems) console.error(`content/factory/i18n: ${p}`);
  console.error('Add the missing overlays (name, Macro names, Prompt, Explanation) for every non-few-shot factory Patch, in every language.');
  process.exit(1);
}
console.log(`factory overlays: ${Object.keys(inputs.slugs).length} factory Patches (${inputs.fewShot.length} few-shot stay English), ${inputs.languages.length} languages, all covered`);
