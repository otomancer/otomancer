import type { Definition, FieldSpec, ParamSpec } from './types.ts';

/**
 * Compares `docs/patch-schema.md` with the machine-readable definition. Returns one message per
 * disagreement; an empty array means the document and the definition agree.
 */
export function checkDocAgainstDefinition(markdown: string, def: Definition): string[] {
  const doc = parseDoc(markdown, def.modSlots);
  const problems: string[] = [...doc.problems];
  const want = describeDefinition(def);

  compareMaps(problems, doc.fields, want.fields);
  compareLists(problems, 'wavetables', doc.enums.wavetables, def.enums.wavetables);
  compareLists(problems, 'divisions', doc.enums.divisions, def.enums.divisions);
  compareLists(problems, 'modDestinations', doc.enums.modDestinations, def.enums.modDestinations);
  compareLists(problems, 'modSources', doc.enums.modSources, def.enums.modSources);

  if (doc.schemaVersion !== def.schemaVersion) {
    problems.push(`schemaVersion: document says ${doc.schemaVersion}, definition has ${def.schemaVersion}`);
  }
  if (doc.paramTotal !== def.params.length) {
    problems.push(`Parameters heading: document says ${doc.paramTotal}, definition has ${def.params.length}`);
  }
  for (const [section, count] of Object.entries(countSections(def.params))) {
    if (doc.sectionCounts[section] !== count) {
      problems.push(`section ${section}: document heading says ${doc.sectionCounts[section]}, definition has ${count}`);
    }
  }
  return problems;
}

type Descriptor = Record<string, unknown>;

interface ParsedDoc {
  schemaVersion: number;
  paramTotal: number;
  sectionCounts: Record<string, number>;
  fields: Map<string, Descriptor>;
  /** Rows of a parameter table that could not be parsed. */
  problems: string[];
  enums: { wavetables: string[]; divisions: string[]; modDestinations: string[]; modSources: string[] };
}

const num = (s: string): number => Number(s.replace('−', '-').replace('+', ''));
const ticks = (s: string): string[] => [...s.matchAll(/`([^`]+)`/g)].map((m) => m[1]!);
const cells = (line: string): string[] => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map((c) => c.trim());
const NUM = '([+\\-−]?[\\d.]+)';

function section(md: string, heading: RegExp): string {
  const lines = md.split('\n');
  const start = lines.findIndex((l) => heading.test(l));
  if (start < 0) return '';
  const level = /^#+/.exec(lines[start]!)![0].length;
  const out: string[] = [];
  for (const l of lines.slice(start + 1)) {
    const m = /^(#+) /.exec(l);
    if (m && m[1]!.length <= level) break;
    out.push(l);
  }
  return out.join('\n');
}

function parseDoc(md: string, modSlots: number): ParsedDoc {
  const wavetables = ticks(
    section(md, /^## Wavetables/).split('\n').filter((l) => /^\| `/.test(l)).map((l) => cells(l)[0]!).join(' '),
  );
  const divisionsLine = /^Ordered: (.*?)\(T =/m.exec(section(md, /^## Divisions/))?.[1] ?? '';
  const divisions = ticks(divisionsLine);

  const modSection = section(md, /^### mod /);
  const destRows = modSection.split('\n').filter((l) => /^\| `/.test(l) && cells(l).length === 2);
  const modDestinations = destRows.flatMap((l) => ticks(cells(l)[0]!));

  const fields = new Map<string, Descriptor>();
  for (const l of destRows) {
    const [names, scale] = cells(l);
    for (const dest of ticks(names!)) fields.set(`modDestination.${dest}`, { fullScale: scale });
  }
  const problems: string[] = [];
  const rows7 = parameterTableRows(md, problems);
  const lfoShapes: { values?: string[] } = {};
  let modSources: string[] = [];

  const resolveEnum = (range: string): string[] => {
    if (/^see \[Wavetables\]/.test(range)) return wavetables;
    if (/^see \[Divisions\]/.test(range)) return divisions;
    if (/^see table below/.test(range)) return modDestinations;
    if (/^same as `lfo1\.shape`/.test(range)) return lfoShapes.values ?? [];
    const sliced = /^`([^`]+)` … `([^`]+)` of \[Divisions\]/.exec(range);
    if (sliced) return divisions.slice(divisions.indexOf(sliced[1]!), divisions.indexOf(sliced[2]!) + 1);
    return ticks(range);
  };

  for (const row of rows7) {
    const [idCell, type, range, unit, curve, def, meaning] = cells(row);
    const id = ticks(idCell!)[0]!;
    const d: Descriptor = { meaning };
    const malformed = (why: string) => problems.push(`malformed row ${id}: ${why}`);
    if (type === 'float' || type === 'int') {
      const m = new RegExp(`^${NUM}\\s*[–…]\\s*${NUM}$`).exec(range!);
      if (!m) { malformed(`range "${range}"`); continue; }
      if (!new RegExp(`^${NUM}$`).test(def!)) { malformed(`default "${def}"`); continue; }
      Object.assign(d, { type, min: num(m[1]!), max: num(m[2]!), unit, curve, default: num(def!) });
    } else if (type === 'bool') {
      if (def !== 'true' && def !== 'false') { malformed(`default "${def}"`); continue; }
      Object.assign(d, { type, default: def === 'true' });
    } else if (type === 'enum') {
      const values = resolveEnum(range!);
      if (values.length === 0 || ticks(def!).length !== 1) { malformed(`enum values "${range}" or default "${def}"`); continue; }
      if (id === 'lfo1.shape') lfoShapes.values = values;
      if (/^mod\[i\]\.source$/.test(id)) modSources = values;
      Object.assign(d, { type, values, default: ticks(def!)[0] });
    } else if (/^array/.test(type!)) {
      const m = /^(\d+)–(\d+) items(?:, each (\d+)–(\d+))?/.exec(range!);
      if (!m) { malformed(`range "${range}"`); continue; }
      Object.assign(d, {
        type: 'array', minLength: num(m[1]!), maxLength: num(m[2]!), unit: unit === '—' ? undefined : unit,
        ...(m[3] !== undefined ? { itemMin: num(m[3]), itemMax: num(m[4]!) } : {}),
        default: /^\[.*\]$/.test(def!.replace(/`/g, '')) ? JSON.parse(def!.replace(/`/g, '')) : def,
      });
    } else {
      malformed(`unknown type "${type}"`);
      continue;
    }
    if (/^mod\[i\]\./.test(id)) {
      for (let slot = 0; slot < modSlots; slot++) fields.set(id.replace('[i]', `[${slot}]`), d);
    } else {
      fields.set(id, d);
    }
  }

  // Macros table: `name`, `value`, `targets`, `targets[j].amount`.
  const macros = section(md, /^## Macros/);
  const macroRow = (name: string) => macros.split('\n').filter((l) => l.startsWith(`| \`${name}\` |`)).map(cells)[0];
  const nameRow = macroRow('name');
  const nameMatch = /^(\d+)–(\d+) characters/.exec(nameRow?.[2] ?? '');
  fields.set('macros.name', { min: nameMatch ? num(nameMatch[1]!) : NaN, max: nameMatch ? num(nameMatch[2]!) : NaN });
  const valueMatch = new RegExp(`^${NUM}–${NUM}$`).exec(macroRow('value')?.[2] ?? '');
  fields.set('macros.value', { min: valueMatch ? num(valueMatch[1]!) : NaN, max: valueMatch ? num(valueMatch[2]!) : NaN });
  const targetsMatch = /^(\d+)–(\d+) items/.exec(macroRow('targets')?.[2] ?? '');
  fields.set('macros.targets', { minLength: targetsMatch ? num(targetsMatch[1]!) : NaN, maxLength: targetsMatch ? num(targetsMatch[2]!) : NaN });
  const amountMatch = new RegExp(`^${NUM}…${NUM} (%)`).exec(macroRow('targets[j].amount')?.[2] ?? '');
  fields.set('macros.amount', {
    min: amountMatch ? num(amountMatch[1]!) : NaN, max: amountMatch ? num(amountMatch[2]!) : NaN, unit: amountMatch?.[3],
  });
  const paramRow = macroRow('targets[j].param');
  fields.set('macros.targetRule', {
    paramType: /^any `(\w+)` parameter/.exec(paramRow?.[2] ?? '')?.[1],
    excludesOthers: /no `int`, enum or bool/.test(paramRow?.[2] ?? ''),
    unique: /Unique within one Macro/.test(paramRow?.[3] ?? ''),
  });
  const macroCount = /`macros` is always an array of exactly \*\*(\d+)\*\* Macros/.exec(macros)?.[1];
  fields.set('macros.count', { count: macroCount ? num(macroCount) : NaN });
  const maxTargets = /(\d+) target slots/.exec(macros)?.[1];
  fields.set('macros.maxTargets', { count: maxTargets ? num(maxTargets) : NaN });

  const paramsSection = section(md, /^## Parameters/);
  const sectionCounts: Record<string, number> = {};
  for (const m of paramsSection.matchAll(/^### (\w+).*\((\d+)\)\s*$/gm)) sectionCounts[m[1]!] = num(m[2]!);

  return {
    schemaVersion: num(/"schemaVersion":\s*(\d+)/.exec(md)?.[1] ?? 'NaN'),
    paramTotal: num(/^## Parameters \((\d+)\)/m.exec(md)?.[1] ?? 'NaN'),
    sectionCounts,
    fields,
    problems,
    enums: { wavetables, divisions, modDestinations, modSources },
  };
}

function describeField(f: FieldSpec | { type: 'array'; minLength: number; maxLength: number; meaning: string }): Descriptor {
  switch (f.type) {
    case 'float':
    case 'int':
      return { meaning: f.meaning, type: f.type, min: f.min, max: f.max, unit: f.unit, curve: f.curve, default: f.default };
    case 'bool':
      return { meaning: f.meaning, type: f.type, default: f.default };
    case 'enum':
      return { meaning: f.meaning, type: f.type, values: [...f.values], default: f.default };
    case 'array':
      return { meaning: f.meaning, type: 'array', minLength: f.minLength, maxLength: f.maxLength };
  }
}

function describeDefinition(def: Definition): { fields: Map<string, Descriptor> } {
  const fields = new Map<string, Descriptor>();
  for (const p of def.params) fields.set(p.id, describeField(p));
  fields.set(def.tempo.id, describeField(def.tempo));
  for (const f of def.pattern.fields) {
    const d = describeField(f);
    if (f.id === 'pattern.chord') {
      const c = def.pattern.chord;
      Object.assign(d, { itemMin: c.itemMin, itemMax: c.itemMax, unit: c.unit, default: [...c.default] });
    }
    if (f.id === 'pattern.steps') {
      const n = def.pattern.steps.defaultCount;
      Object.assign(d, { default: n === 1 ? 'one default step' : `${n} default steps` });
    }
    fields.set(f.id, d);
  }
  for (const f of def.pattern.stepFields) fields.set(f.id, describeField(f));
  fields.set('macros.name', { min: def.macros.nameLength.min, max: def.macros.nameLength.max });
  fields.set('macros.value', { min: def.macros.value.min, max: def.macros.value.max });
  fields.set('macros.targets', { minLength: 0, maxLength: def.macros.maxTargets });
  fields.set('macros.amount', { min: def.macros.amount.min, max: def.macros.amount.max, unit: def.macros.amount.unit });
  fields.set('macros.targetRule', {
    paramType: def.macros.target.paramType,
    excludesOthers: def.macros.target.paramType === 'float',
    unique: def.macros.target.unique,
  });
  for (const [dest, fullScale] of Object.entries(def.modDestinationFullScale)) fields.set(`modDestination.${dest}`, { fullScale });
  fields.set('macros.count', { count: def.macros.count });
  fields.set('macros.maxTargets', { count: def.macros.maxTargets });
  return { fields };
}

const canon = (d: Descriptor): string =>
  JSON.stringify(Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b))));

function compareMaps(problems: string[], inDoc: Map<string, Descriptor>, inDef: Map<string, Descriptor>): void {
  for (const [id, d] of inDoc) {
    const w = inDef.get(id);
    if (!w) problems.push(`${id}: in the document, missing from the definition`);
    else if (canon(d) !== canon(w)) problems.push(`${id}: document ${canon(d)} vs definition ${canon(w)}`);
  }
  for (const id of inDef.keys()) if (!inDoc.has(id)) problems.push(`${id}: in the definition, missing from the document`);
}

function compareLists(problems: string[], name: string, inDoc: readonly string[], inDef: readonly string[]): void {
  if (JSON.stringify(inDoc) !== JSON.stringify(inDef)) {
    problems.push(`${name}: document [${inDoc.join(', ')}] vs definition [${inDef.join(', ')}]`);
  }
}

function countSections(params: readonly ParamSpec[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const p of params) {
    const s = p.id.startsWith('mod[') ? 'mod' : p.id.split('.')[0]!;
    counts[s] = (counts[s] ?? 0) + 1;
  }
  return counts;
}

/**
 * Rows of every table whose header is `| id | type | range | unit | curve | default | meaning |`. A row that does
 * not have all 7 cells is reported, never skipped.
 */
function parameterTableRows(md: string, problems: string[]): string[] {
  const rows: string[] = [];
  let inTable = false;
  for (const line of md.split('\n')) {
    if (/^\| id \|/.test(line)) { inTable = true; continue; }
    if (!inTable) continue;
    if (!line.startsWith('|')) { inTable = false; continue; }
    if (/^\|[-| ]+\|$/.test(line)) continue;
    if (cells(line).length !== 7) problems.push(`malformed row ${ticks(line)[0] ?? line}: ${cells(line).length} cells, expected 7`);
    else rows.push(line);
  }
  return rows;
}
