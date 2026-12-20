import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const wasmPath = fileURLToPath(new URL('../../../build/wasm/otomancer_core.wasm', import.meta.url));

/** The real core, compiled from the WASM build. The tests need `pnpm build:wasm` first. */
export function compileCore(): WebAssembly.Module {
  if (!existsSync(wasmPath)) throw new Error(`${wasmPath} is missing: run "pnpm build:wasm" first`);
  return new WebAssembly.Module(readFileSync(wasmPath));
}
