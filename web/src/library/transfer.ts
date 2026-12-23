// Patches leaving and entering the app: single-sound export, the three import shapes and the share-link codec
// ([Library v1, Export and import](../../../docs/library.md#export-and-import) and [Share via URL](../../../docs/library.md#share-via-url)).
// Pure functions: no storage, no DOM. Provenance outside a backup travels as text only, never as local ids.
import { definition } from '@otomancer/schema';
import type { Definition, PatchJson } from '@otomancer/schema';
import { validatePatch } from '../validation/validate.ts';
import type { Correction } from '../validation/validate.ts';
import type { Provenance } from './entry.ts';
import { migratePatch } from './migrate.ts';

export const BACKUP_FORMAT = 'otomancer-library';
export const BACKUP_VERSION = 1;
export const SHARE_PREFIX = 'p1.';
/** A link that inflates beyond this is not a Patch (the worst case is about 4 KB of JSON). */
const MAX_SHARE_JSON = 64 * 1024;

/** The app's own rejection reasons; the UI maps each to a message. Validator reasons (`path: reason`) pass through as raw text. */
export const REASONS = {
  newer: 'created with a newer version',
  damaged: 'the link is damaged',
  tooLarge: 'the link is too large to be a Patch',
  unknownLink: 'not a share link this version understands',
  notLibraryLink: 'a link carries one Patch, not a Library',
  notTransfer: 'not a Patch or a Library backup',
  unreadableBackup: 'not a readable Library backup',
  notEntry: 'not a Library entry',
} as const;

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function textCapture(raw: unknown, str: (v: unknown) => string | undefined): Provenance['capture'] | undefined {
  if (!isObject(raw) || typeof raw.position !== 'number' || !Number.isFinite(raw.position) || !Array.isArray(raw.parents)) return undefined;
  const parents = raw.parents.slice(0, 2).map((parent) => {
    const p = isObject(parent) ? parent : {};
    const refinements = Array.isArray(p.refinements) ? p.refinements.filter((r): r is string => typeof r === 'string').slice(0, 50).map((r) => r.slice(0, 4000)) : [];
    return {
      name: str(p.name) ?? '',
      ...(str(p.prompt) ? { prompt: str(p.prompt) } : {}),
      ...(refinements.length > 0 ? { refinements } : {}),
      ...(str(p.explanation) ? { explanation: str(p.explanation) } : {}),
      ...(str(p.imageReading) ? { imageReading: str(p.imageReading) } : {}),
    };
  });
  return { position: Math.min(1, Math.max(0, raw.position)), parents: parents as NonNullable<Provenance['capture']>['parents'] };
}

/** The text-only part of a Provenance: what a file or link may carry. Local ids (`links`) never leave the Library. */
export function textProvenance(p: unknown): Provenance {
  if (!isObject(p)) return {};
  const str = (v: unknown) => (typeof v === 'string' && v !== '' ? v.slice(0, 4000) : undefined);
  const refinements = Array.isArray(p.refinements) ? p.refinements.filter((r): r is string => typeof r === 'string').slice(0, 50).map((r) => r.slice(0, 4000)) : [];
  const out: Record<string, unknown> = {};
  const prompt = str(p.prompt);
  const explanation = str(p.explanation);
  const imageReading = str(p.imageReading);
  const provider = str(p.provider);
  const model = str(p.model);
  const editedFrom = str(p.editedFrom);
  if (prompt) out.prompt = prompt;
  if (refinements.length > 0) out.refinements = refinements;
  if (explanation) out.explanation = explanation;
  if (imageReading) out.imageReading = imageReading;
  if (provider) out.provider = provider;
  if (model) out.model = model;
  if (editedFrom) out.editedFrom = editedFrom;
  const capture = textCapture(p.capture, str);
  if (capture) out.capture = capture;
  return out as Provenance;
}

export type PatchCheck =
  | { readonly ok: true; readonly patch: PatchJson; readonly report: readonly Correction[] }
  | { readonly ok: false; readonly reason: string };

/** Migrates a stored or incoming Patch to the current `schemaVersion` and validates it with the import rules. */
export function checkPatch(raw: unknown, def: Definition = definition): PatchCheck {
  const migrated = migratePatch(raw);
  if (!migrated.ok && migrated.reason === 'newer') return { ok: false, reason: REASONS.newer };
  const result = validatePatch(def, migrated.ok ? migrated.patch : raw, 'import');
  if (result.ok) return { ok: true, patch: result.patch, report: result.report };
  return { ok: false, reason: result.errors.slice(0, 3).map((e) => `${e.path}: ${e.reason}`).join('; ') + (result.errors.length > 3 ? ` (and ${result.errors.length - 3} more)` : '') };
}

/** A single-sound export: the bare Patch, or `{ patch, provenance }` when provenance is asked for. */
export function exportPatch(patch: PatchJson, provenance?: Provenance): string {
  return JSON.stringify(provenance === undefined ? patch : { patch, provenance: textProvenance(provenance) });
}

export type Transfer =
  | { readonly ok: true; readonly kind: 'patch'; readonly patch: PatchJson; readonly provenance: Provenance | undefined; readonly report: readonly Correction[] }
  | { readonly ok: true; readonly kind: 'backup'; readonly entries: readonly unknown[]; readonly generations: readonly unknown[]; readonly favourites: readonly string[] }
  | { readonly ok: false; readonly reason: string };

/** Recognises the three file shapes. A backup's entries are checked one by one by the Library; a Patch is checked here. */
export function parseTransfer(text: string, def: Definition = definition): Transfer {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch (e) {
    return { ok: false, reason: `invalid JSON: ${(e as Error).message}` };
  }
  if (!isObject(value)) return { ok: false, reason: REASONS.notTransfer };
  if (value.format === BACKUP_FORMAT) {
    if (typeof value.version === 'number' && value.version > BACKUP_VERSION) return { ok: false, reason: REASONS.newer };
    if (value.version !== BACKUP_VERSION || !Array.isArray(value.entries)) return { ok: false, reason: REASONS.unreadableBackup };
    return {
      ok: true,
      kind: 'backup',
      entries: value.entries,
      generations: Array.isArray(value.generations) ? value.generations : [],
      favourites: Array.isArray(value.favourites) ? value.favourites.filter((f): f is string => typeof f === 'string') : [],
    };
  }
  const withProvenance = isObject(value.patch) && !('schemaVersion' in value);
  const checked = checkPatch(withProvenance ? value.patch : value, def);
  if (!checked.ok) return checked;
  return { ok: true, kind: 'patch', patch: checked.patch, provenance: withProvenance && 'provenance' in value ? textProvenance(value.provenance) : undefined, report: checked.report };
}

const toBase64Url = (bytes: Uint8Array): string => {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
};
const fromBase64Url = (data: string): Uint8Array | null => {
  if (!/^[A-Za-z0-9_-]*$/.test(data) || data.length % 4 === 1) return null;
  const binary = atob(data.replaceAll('-', '+').replaceAll('_', '/'));
  return Uint8Array.from(binary, (c) => c.charCodeAt(0));
};

/** The share fragment without its `#`: `p1.<data>`. One Patch per link; provenance only when given. */
export async function encodeShare(patch: PatchJson, provenance?: Provenance): Promise<string> {
  const json = new TextEncoder().encode(exportPatch(patch, provenance));
  const compressed = new Blob([json as BlobPart]).stream().pipeThrough(new CompressionStream('deflate-raw'));
  return SHARE_PREFIX + toBase64Url(new Uint8Array(await new Response(compressed).arrayBuffer()));
}

async function inflate(bytes: Uint8Array): Promise<string | null> {
  const reader = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_SHARE_JSON) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const all = new Uint8Array(size);
  let at = 0;
  for (const c of chunks) {
    all.set(c, at);
    at += c.length;
  }
  return new TextDecoder().decode(all);
}

export type ShareResult =
  | { readonly ok: true; readonly patch: PatchJson; readonly provenance: Provenance | undefined; readonly report: readonly Correction[] }
  | { readonly ok: false; readonly reason: string };

/** Decodes, migrates and validates a share fragment (with or without its `#`). Never throws. */
export async function decodeShare(fragment: string, def: Definition = definition): Promise<ShareResult> {
  const body = fragment.replace(/^#/, '');
  if (!body.startsWith(SHARE_PREFIX)) return { ok: false, reason: REASONS.unknownLink };
  try {
    const bytes = fromBase64Url(body.slice(SHARE_PREFIX.length));
    if (!bytes || bytes.length === 0) return { ok: false, reason: REASONS.damaged };
    const text = await inflate(bytes);
    if (text === null) return { ok: false, reason: REASONS.tooLarge };
    const parsed = parseTransfer(text, def);
    if (!parsed.ok) return parsed;
    if (parsed.kind !== 'patch') return { ok: false, reason: REASONS.notLibraryLink };
    return { ok: true, patch: parsed.patch, provenance: parsed.provenance, report: parsed.report };
  } catch {
    return { ok: false, reason: REASONS.damaged };
  }
}
