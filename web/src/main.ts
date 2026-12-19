import './fonts.css';
import { mount } from 'svelte';
import App from './App.svelte';
import { WebEngineHost } from './engine/webEngineHost.ts';
import workletUrl from './engine/processor.ts?worker&url';

const host = new WebEngineHost({
  wasmUrl: `${import.meta.env.BASE_URL}llm_synth_core.wasm`,
  workletUrl,
});

mount(App, { target: document.getElementById('app')!, props: { host } });
