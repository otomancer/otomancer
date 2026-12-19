// Checks a serial capture of the Daisy benchmark firmware against the acceptance figures and prints the per-module costs.
//   node scripts/daisy-bench/check.ts <capture.txt | ->  [--allow-host]
// Exit code: 0 accepted, 1 not accepted, 2 unreadable capture. The capture is the text the board prints over USB serial
// (README: firmware/daisy-bench); other log lines in it are ignored and the last complete report wins.
import { readFileSync } from 'node:fs';
import { evaluate, formatEvaluation, parseReport } from './report.ts';

function main(argv: string[]): number {
  const file = argv.find((a) => !a.startsWith('--'));
  if (!file) {
    console.error('usage: node scripts/daisy-bench/check.ts <capture.txt | -> [--allow-host]');
    return 2;
  }
  try {
    const report = parseReport(readFileSync(file === '-' ? 0 : file, 'utf8'));
    const evaluation = evaluate(report, { allowHost: argv.includes('--allow-host') });
    console.log(formatEvaluation(report, evaluation));
    return evaluation.accepted ? 0 : 1;
  } catch (e) {
    console.error((e as Error).message);
    return 2;
  }
}

if (import.meta.main) process.exit(main(process.argv.slice(2)));
