// Parses the benchmark's serial output (format: firmware/daisy-bench/src/bench_runner.h) and checks the Daisy Seed3
// acceptance figures (docs/testing.md, Daisy Seed3 acceptance figures). Pure functions, no I/O.

export interface RunResult {
  name: string;
  notes: number;
  blocks: number;
  frames: number;
  /** Average cycles per sample over the measuring window. */
  cyclesPerSample: number;
  maxBlock: number;
  minBlock: number;
  peakVoices: number;
  checksum: string;
}

export interface BenchReport {
  firmware: string;
  patch: string;
  inputs: string;
  sampleRate: number;
  block: number;
  voices: number;
  reverbLines: number;
  cpuHz: number;
  overhead: number;
  scriptNotes: number;
  initMs?: number;
  initCycles?: number;
  runs: Record<string, RunResult>;
  errors: string[];
  complete: boolean;
}

/** The share of the cycle budget the 8 voices plus effects may use. */
export const BUDGET_SHARE = 0.7;
export const WAVETABLE_LIMIT_MS = 3000;
/** The CPU clocks a Daisy Seed runs at (libDaisy: 400 MHz, or 480 MHz with the boost). Anything else means the clock was read wrongly. */
export const DAISY_CPU_HZ = [400_000_000, 480_000_000];

const fields = (line: string): Record<string, string> => {
  const out: Record<string, string> = {};
  for (const m of line.matchAll(/(?:^|\s)([a-z_0-9]+)=(\S*)/g)) out[m[1]!] = m[2]!;
  return out;
};

const num = (f: Record<string, string>, key: string, line: string): number => {
  const v = Number(f[key]);
  if (f[key] === undefined || f[key] === '' || !Number.isFinite(v)) throw new Error(`report line has no numeric ${key}: ${line}`);
  return v;
};

/**
 * Parses the last report in a serial capture (a terminal may show several, the firmware repeats it, and other log lines are
 * ignored). Throws when there is no report header. `complete` is false when the capture was cut before DONE.
 */
export function parseReport(text: string): BenchReport {
  const lines = text.split(/\r?\n/).map((l) => l.trim());
  const start = lines.map((l, i) => (l.startsWith('LLMBENCH ') ? i : -1)).filter((i) => i >= 0).pop();
  if (start === undefined) throw new Error('no "LLMBENCH" header line: this is not the benchmark firmware output');
  const r: BenchReport = {
    firmware: '', patch: '', inputs: '', sampleRate: 0, block: 0, voices: 0, reverbLines: 0, cpuHz: 0, overhead: 0, scriptNotes: 0,
    runs: {}, errors: [], complete: false,
  };
  for (const line of lines.slice(start)) {
    const f = fields(line);
    if (line.startsWith('LLMBENCH ')) {
      r.firmware = f.fw ?? '';
      r.patch = f.patch ?? '';
      r.inputs = f.inputs ?? '';
    } else if (line.startsWith('CONFIG ')) {
      Object.assign(r, {
        sampleRate: num(f, 'sr', line), block: num(f, 'block', line), voices: num(f, 'voices', line), reverbLines: num(f, 'reverb_lines', line),
        cpuHz: num(f, 'cpu_hz', line), overhead: num(f, 'overhead', line),
      });
    } else if (line.startsWith('SCRIPT ')) {
      r.scriptNotes = num(f, 'notes', line);
    } else if (line.startsWith('WAVETABLE ')) {
      r.initMs = num(f, 'init_ms', line);
      r.initCycles = num(f, 'init_cycles', line);
    } else if (line.startsWith('RUN ')) {
      const name = f.name ?? '';
      r.runs[name] = {
        name, notes: num(f, 'notes', line), blocks: num(f, 'blocks', line), frames: num(f, 'blocks', line) * r.block,
        cyclesPerSample: num(f, 'cps100', line) / 100, maxBlock: num(f, 'max_block', line), minBlock: num(f, 'min_block', line),
        peakVoices: num(f, 'peak', line), checksum: f.sum ?? '',
      };
    } else if (line.startsWith('ERROR ')) {
      r.errors.push(line.slice(6));
    } else if (line === 'DONE') {
      r.complete = true;
    }
  }
  return r;
}

export interface Check {
  name: string;
  ok: boolean;
  detail: string;
}

export interface ModuleCost {
  name: string;
  cyclesPerSample: number;
  note: string;
}

export interface Evaluation {
  checks: Check[];
  accepted: boolean;
  budgetPerSample: number;
  limitPerSample: number;
  /** Cycles per sample of the 8-voice run, the acceptance figure; undefined when it was not measured. */
  figure?: number;
  modules: ModuleCost[];
  warnings: string[];
}

/** Printed under the per-module table: the rows come from differences between runs and overlap. */
export const MODULE_COST_NOTE =
  'The rows overlap and do not sum: "engine, no voice sounding" already contains the effects chain (on silence), "effects chain" is measured on a noise input, and "one voice" and "8 voices" are differences between runs. Only the last row is an acceptance figure. The core has no per-stage bypass, so Drive, Chorus, Delay, Reverb and Tone cannot be split without instrumenting it (README, per-module cost).';

/**
 * The two acceptance figures: 8 voices plus effects <= 70 % of the budget (cpu_hz / sample rate, ~10k cycles per sample at
 * 480 MHz and 48 kHz), wavetable generation at boot <= 3 s. The budget comes from the reported `cpu_hz`, so a clock that is
 * not 400 or 480 MHz fails the check instead of silently giving a wrong budget. A host capture (fw=host) is refused.
 * `allowHost` is for tests only (it also skips the clock check); the CLI has no flag for it.
 */
export function evaluate(r: BenchReport, opts: { allowHost?: boolean } = {}): Evaluation {
  const checks: Check[] = [];
  const warnings: string[] = [];
  const add = (name: string, ok: boolean, detail: string) => checks.push({ name, ok, detail });

  add('report is complete', r.complete && r.errors.length === 0, r.errors.length ? `firmware error: ${r.errors.join('; ')}` : r.complete ? 'DONE seen' : 'no DONE line: the capture is cut off');
  add('measured on a Daisy', r.firmware === 'daisy' || !!opts.allowHost, r.firmware === 'daisy' ? 'fw=daisy' : `fw=${r.firmware}: not a board measurement`);
  add('plausible Daisy CPU clock', !!opts.allowHost || DAISY_CPU_HZ.includes(r.cpuHz), `cpu_hz=${r.cpuHz} (a Daisy Seed runs at ${DAISY_CPU_HZ.join(' or ')})`);
  add('polyphony 8', r.voices === 8, `the core was built with ${r.voices} voices`);

  const budget = r.sampleRate > 0 ? r.cpuHz / r.sampleRate : NaN;
  const limit = budget * BUDGET_SHARE;
  const v8 = r.runs['voices-8'];
  let figure: number | undefined;
  if (!v8) {
    add('8 voices plus effects <= 70 % of the budget', false, 'no voices-8 run in the report');
  } else {
    figure = v8.cyclesPerSample;
    add('8 voices sounded during the measurement', v8.peakVoices === 8, `peak ${v8.peakVoices} voices`);
    add(
      '8 voices plus effects <= 70 % of the budget',
      figure <= limit,
      `${figure.toFixed(0)} cycles/sample vs limit ${limit.toFixed(0)} (${((100 * figure) / budget).toFixed(1)} % of ${budget.toFixed(0)})`,
    );
    const worst = v8.maxBlock / r.block;
    if (worst > budget) warnings.push(`the worst block needed ${worst.toFixed(0)} cycles/sample, over 100 % of the budget: a real audio callback would underrun there`);
  }
  if (r.initMs === undefined) add('wavetable generation <= 3 s', false, 'no WAVETABLE line in the report');
  else add('wavetable generation <= 3 s', r.initMs <= WAVETABLE_LIMIT_MS, `${r.initMs} ms (${r.initCycles} cycles on the 32-bit counter, wraps after 2^32)`);
  if (r.reverbLines !== 8) warnings.push(`built with the ${r.reverbLines}-line reverb: this is the lite option, not the unchanged default core`);

  // Per-module costs, as differences between the runs (the core exposes no per-module hook).
  const modules: ModuleCost[] = [];
  const run = (n: string) => r.runs[n]?.cyclesPerSample;
  const v0 = run('voices-0'), v1 = run('voices-1'), fx = run('fx-only');
  if (v0 !== undefined) modules.push({ name: 'engine, no voice sounding', cyclesPerSample: v0, note: 'voices-0: control rate plus the effects chain on silence (includes the effects row, on a different input)' });
  if (fx !== undefined) modules.push({ name: 'effects chain', cyclesPerSample: fx, note: 'fx-only: the whole chain (Drive, Chorus, Delay, Reverb, Tone, limiter) on a noise input; not split further' });
  if (v1 !== undefined && v8) modules.push({ name: 'one voice', cyclesPerSample: (v8.cyclesPerSample - v1) / 7, note: '(voices-8 minus voices-1) / 7: oscillators, filter, envelopes, modulation; effects cost cancels out only if constant' });
  if (v0 !== undefined && v8) modules.push({ name: '8 voices', cyclesPerSample: v8.cyclesPerSample - v0, note: 'voices-8 minus voices-0: the voices plus the extra effects cost on a sounding input' });
  if (v8) modules.push({ name: 'total, 8 voices plus effects', cyclesPerSample: v8.cyclesPerSample, note: 'voices-8: the acceptance figure' });

  return { checks, accepted: checks.every((c) => c.ok), budgetPerSample: budget, limitPerSample: limit, figure, modules, warnings };
}

export function formatEvaluation(r: BenchReport, e: Evaluation): string {
  const out: string[] = [];
  out.push(`Patch ${r.patch}, ${r.sampleRate} Hz, block ${r.block}, ${r.voices} voices, ${r.reverbLines}-line reverb, ${r.cpuHz} Hz CPU, inputs ${r.inputs}`);
  out.push('');
  out.push('Per-module cost (cycles per sample):');
  for (const m of e.modules) out.push(`  ${m.name.padEnd(30)} ${m.cyclesPerSample.toFixed(0).padStart(7)}  ${((100 * m.cyclesPerSample) / e.budgetPerSample).toFixed(1).padStart(5)} %  ${m.note}`);
  out.push('  ' + MODULE_COST_NOTE);
  out.push('');
  out.push('Acceptance:');
  for (const c of e.checks) out.push(`  ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}: ${c.detail}`);
  for (const w of e.warnings) out.push(`  warn ${w}`);
  out.push('');
  out.push(e.accepted ? 'ACCEPTED' : 'NOT ACCEPTED');
  return out.join('\n');
}
