// All the words of the site, per language. English only for v1 (ticket 36); add a language by adding a key here.
export type Lang = 'en';

export const text = {
  en: {
    title: 'Otomancer — a synthesizer you program with words',
    description: 'Describe a sound, get a playable synth Patch. Bring your own key, or play the Factory Patches with none. No account, no server of ours.',
    lead: 'Describe a sound in words. Otomancer turns it into a real synthesizer instrument that you play from a MIDI controller or the computer keyboard.',
    openApp: 'Open the app',
    heroNote: 'In your browser. No account, no install, no key needed to start.',
    songTitle: 'Listen first',
    songNote: 'A short piece made with the engine itself, from Factory Patches only. Nothing recorded elsewhere, no samples.',
    songSoon: 'A short piece made with the engine itself is coming here.',
    presetsTitle: 'The Factory Patches',
    presetsIntro: 'Each sound below was rendered offline by the same synth engine that runs in the app. Press play, then open it in the app and play it yourself.',
    listen: 'Listen',
    navListen: 'Listen', navPatches: 'Patches', navHow: 'How', navNeeds: 'Needs', navOpen: 'Open', navScreens: 'Screens',
    newPattern: 'new pattern',
    glyphNote: 'Each glyph is drawn from the Patch’s name.',
    explanation: 'How it was built',
    playInApp: 'open in the app →',
    howTitle: 'How it works',
    steps: [
      { title: '1. Describe', body: 'Type what you hear in your head: “fat rubbery bass that bounces”.' },
      { title: '2. Get a Patch', body: 'A language model answers with a Patch for the engine: oscillators, filter, envelopes, effects, four Macros and an optional arpeggio or sequence.' },
      { title: '3. Play', body: 'It is an instrument, not a recording. Play it from a MIDI controller or the computer keyboard.' },
    ],
    features: [
      { title: 'Variations.', body: 'Ask for up to four takes on the same Prompt and audition them.' },
      { title: 'Refinement.', body: 'Say “darker” or “more movement” and the Patch changes, not the whole sound.' },
      { title: 'Morph.', body: 'Glide between two Patches while you play.' },
      { title: 'Library.', body: 'Everything you keep stays on your device. Export it, or share one Patch as a link.' },
    ],
    needsTitle: 'What it needs',
    needsBody: 'Generating a sound needs a key from your own provider: Anthropic, OpenAI, Gemini, or any OpenAI-compatible endpoint, including local ones such as Ollama or LM Studio. Everything else works with no key: the Factory Patches, editing, the Library, Morph, Patterns, MIDI and keyboard play.',
    privacyTitle: 'Privacy, in plain words',
    privacyBody: 'Your key stays in your browser. Requests go from your browser straight to the provider you chose. There is no server of ours in the middle, no account, no analytics, and this page loads no third-party scripts or fonts either.',
    openTitle: 'Open source',
    openBody: 'Otomancer is free software under the MIT licence.',
    repo: 'Source code on GitHub',
    footer: 'Otomancer — the app is at otomancer.app.',
    shots: [
      { file: 'start.png', w: 1440, h: 1100, alt: 'The app at start-up: the Library rail with the Factory Patches, the Prompt box and the keyboard.', caption: 'Start: the Factory Patches are ready to play.' },
      { file: 'variations.png', w: 1440, h: 1100, alt: 'A Generation with its Variations as cards and the Explanation of the chosen one.', caption: 'A Prompt becomes up to four Variations.' },
      { file: 'morph.png', w: 1440, h: 1100, alt: 'The Morph tab with two Patches and the position slider between them.', caption: 'Morph between two Patches.' },
      { file: 'perform.png', w: 1440, h: 1100, alt: 'Perform mode: the four Macros, the visualizations and a large keyboard.', caption: 'Perform mode.' },
    ],
  },
} as const;
