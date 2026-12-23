// @ts-check
// The blind listening page (docs/testing.md, Blind listening). A classic script, so that the page opens from disk. It
// reads `listen.json` and the audio beside it, nothing that says where a sound came from.
(() => {
  /** @typedef {import('../src/listening.ts').ListenManifest} Manifest */
  /** @typedef {Manifest['generations'][number]} Generation */
  /** @typedef {import('../src/listening.ts').Round2} Round2 */
  /** @typedef {import('../src/matchingListen.ts').MatchingManifest} MatchingManifest */
  /** @typedef {{ratings: Record<string, {fit?: number, usable?: boolean}>, distinct: Record<string, boolean>, locked: boolean, round2?: Round2}} State */

  const byId = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
  const lock = /** @type {HTMLButtonElement} */ (byId('lock'));

  /** @type {Manifest} */ let manifest;
  /** @type {Map<string, string>} file name -> object URL, so that no name reaches the page */ let audio;
  /** @type {Map<string, string>} the same for the images of a matching session */ let pictures = new Map();
  /** @type {MatchingManifest | undefined} set instead of `manifest` when the folder is a matching session */ let matching;
  /** @type {Record<string, string>} matching: trial key -> the picked image's file name */ let picks = {};
  /** @type {State} */ let state;

  const storageKey = () => `otomancer-listen:${matching ? matching.session : manifest.session}`;
  const save = () => localStorage.setItem(storageKey(), JSON.stringify(matching ? picks : state));

  /**
   * @param {string} tag
   * @param {Record<string, string>} [attributes]
   * @param {...(Node | string)} children
   */
  function el(tag, attributes = {}, ...children) {
    const node = document.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) node.setAttribute(name, value);
    node.append(...children);
    return node;
  }

  function player(/** @type {string} */ file) {
    const src = audio.get(file);
    if (!src) throw new Error('the folder does not have every sound listen.json names');
    return el('audio', { controls: '', preload: 'metadata', src });
  }

  /**
   * One yes-or-no or 1-5 question as radio buttons.
   * @param {string} name
   * @param {string} legend
   * @param {[text: string, label: string, value: number | boolean][]} options
   * @param {number | boolean | undefined} chosen
   * @param {boolean} disabled
   * @param {(value: any) => void} choose
   */
  function question(name, legend, options, chosen, disabled, choose) {
    const set = el('fieldset', {}, el('legend', {}, legend));
    for (const [text, label, value] of options) {
      const input = /** @type {HTMLInputElement} */ (el('input', { type: 'radio', name, 'aria-label': label }));
      input.checked = chosen === value;
      input.disabled = disabled;
      input.addEventListener('change', () => {
        choose(value);
        save();
        progress();
      });
      set.append(el('label', {}, input, ` ${text}`));
    }
    return set;
  }

  /** @returns {[string, string, number][]} */
  const fits = () => [1, 2, 3, 4, 5].map((n) => [String(n), `Fit ${n}`, n]);

  function ratingSection(/** @type {Generation} */ g) {
    const section = el('section', { class: 'generation' }, el('h2', {}, g.text));
    if (g.reference) section.append(el('div', { class: 'sound' }, el('span', { class: 'name' }, 'Starting sound'), player(g.reference)));
    g.items.forEach((item, i) => {
      const rating = (state.ratings[item.key] ??= {});
      section.append(
        el(
          'div',
          { class: 'item' },
          el('span', { class: 'name' }, `Sound ${'ABCDEFGH'[i]}`),
          player(item.audio),
          question(`fit-${item.key}`, 'Fit', fits(), rating.fit, state.locked, (v) => (rating.fit = v)),
          question(`use-${item.key}`, '', [['usable', 'Usable', true], ['not usable', 'Not usable', false]], rating.usable, state.locked, (v) => (rating.usable = v)),
        ),
      );
    });
    return section;
  }

  /** The Generations round 2 asks about, once its file is in. */
  const asked = () => manifest.generations.filter((g) => state.round2?.distinct[g.id]);

  function distinctSection(/** @type {Generation} */ g) {
    const section = el('section', { class: 'distinct' }, el('h2', {}, g.text));
    for (const [i, file] of (state.round2?.distinct[g.id] ?? []).entries()) section.append(el('div', { class: 'sound' }, el('span', { class: 'name' }, `Sound ${i + 1}`), player(file)));
    section.append(question(`distinct-${g.id}`, 'Are these clearly distinct?', [['yes', 'Yes, distinct', true], ['no', 'No, too alike', false]], state.distinct[g.id], false, (v) => (state.distinct[g.id] = v)));
    return section;
  }

  /**
   * Matching mode: one sound, four images, no name. The images are shown as files of the folder under opaque names.
   * @param {MatchingManifest['trials'][number]} trial
   * @param {number} n
   */
  function trialSection(trial, n) {
    const section = el('section', { class: 'trial' }, el('h2', {}, `Sound ${n + 1}`), el('div', { class: 'sound' }, player(trial.audio)));
    const choices = el('div', { class: 'choices' });
    trial.choices.forEach((choice, i) => {
      const src = pictures.get(choice.image);
      if (!src) throw new Error('the folder does not have every image listen.json names');
      const input = /** @type {HTMLInputElement} */ (el('input', { type: 'radio', name: `pick-${trial.key}`, 'aria-label': `Image ${'ABCD'[i]}` }));
      input.checked = picks[trial.key] === choice.image;
      input.addEventListener('change', () => {
        picks[trial.key] = choice.image;
        save();
        progress();
      });
      choices.append(el('label', { class: 'choice' }, el('span', {}, `Image ${'ABCD'[i]}`), el('img', { src, alt: `Image ${'ABCD'[i]}` }), input));
    });
    section.append(choices);
    return section;
  }

  const rated = () => manifest.generations.flatMap((g) => g.items).filter((i) => state.ratings[i.key]?.fit !== undefined && state.ratings[i.key]?.usable !== undefined).length;

  function progress() {
    if (matching) {
      const done = matching.trials.filter((t) => picks[t.key] !== undefined).length;
      byId('progress').textContent = `Picked ${done} of ${matching.trials.length} sounds`;
      lock.hidden = true;
      /** @type {HTMLButtonElement} */ (byId('export')).disabled = done < matching.trials.length;
      return;
    }
    /** @type {HTMLButtonElement} */ (byId('export')).disabled = false;
    const items = manifest.generations.reduce((n, g) => n + g.items.length, 0);
    const second = state.round2 ? `Round 2: ${Object.keys(state.distinct).length} of ${asked().length} groups` : 'Round 2: choose its file';
    byId('progress').textContent = state.locked ? second : `Round 1: ${rated()} of ${items} sounds`;
    lock.hidden = state.locked;
    lock.disabled = rated() < items;
  }

  function show() {
    // Round 2 comes first on the page once the ratings are locked; they stay below, read only.
    const second = state.locked ? asked().map(distinctSection) : [];
    byId('round2').hidden = !state.locked;
    byId('session').replaceChildren(...second, ...manifest.generations.map(ratingSection));
    byId('bar').hidden = false;
    progress();
  }

  byId('folder').addEventListener('change', async (event) => {
    const files = [.../** @type {HTMLInputElement} */ (event.target).files ?? []];
    byId('problem').textContent = '';
    try {
      const listing = files.find((f) => f.name === 'listen.json');
      if (!listing) throw new Error('there is no listen.json in this folder');
      const loaded = JSON.parse(await listing.text());
      audio = new Map(files.filter((f) => f.name.endsWith('.wav')).map((f) => [f.name, URL.createObjectURL(f)]));
      pictures = new Map(files.filter((f) => f.name.endsWith('.jpg')).map((f) => [f.name, URL.createObjectURL(f)]));
      if (loaded.kind === 'matching') {
        matching = loaded;
        picks = JSON.parse(localStorage.getItem(storageKey()) ?? 'null') ?? {};
        byId('round2').hidden = true;
        byId('session').replaceChildren(...loaded.trials.map(trialSection));
        byId('bar').hidden = false;
        progress();
        return;
      }
      matching = undefined;
      manifest = loaded;
      state = JSON.parse(localStorage.getItem(storageKey()) ?? 'null') ?? { ratings: {}, distinct: {}, locked: false };
      show();
    } catch (e) {
      byId('session').replaceChildren();
      byId('bar').hidden = true;
      byId('round2').hidden = true;
      byId('problem').textContent = /** @type {Error} */ (e).message;
    }
  });

  byId('round2-file').addEventListener('change', async (event) => {
    const file = /** @type {HTMLInputElement} */ (event.target).files?.[0];
    if (!file) return;
    byId('problem').textContent = '';
    try {
      const chosen = /** @type {Round2} */ (JSON.parse(await file.text()));
      if (chosen.session !== manifest.session || !chosen.distinct) throw new Error('this is not the round 2 file of this listening session');
      state.round2 = chosen;
      save();
      show();
    } catch (e) {
      byId('problem').textContent = /** @type {Error} */ (e).message;
    }
  });

  // One sound at a time.
  document.addEventListener(
    'play',
    (event) => {
      for (const other of document.querySelectorAll('audio')) if (other !== event.target) other.pause();
    },
    true,
  );

  lock.addEventListener('click', () => {
    state.locked = true;
    save();
    show();
    window.scrollTo(0, 0);
  });

  byId('export').addEventListener('click', () => {
    if (matching) {
      const scores = { scoresFormat: 1, kind: 'matching', session: matching.session, answers: picks };
      const link = /** @type {HTMLAnchorElement} */ (el('a', { download: 'listening.json' }));
      link.href = URL.createObjectURL(new Blob([JSON.stringify(scores, null, 2)], { type: 'application/json' }));
      link.click();
      URL.revokeObjectURL(link.href);
      return;
    }
    // Only finished ratings: a sound with one of the two answers is not scored yet.
    const ratings = Object.fromEntries(Object.entries(state.ratings).filter(([, r]) => r.fit !== undefined && r.usable !== undefined));
    const scores = { scoresFormat: 1, session: manifest.session, ratings, distinct: state.distinct };
    const link = /** @type {HTMLAnchorElement} */ (el('a', { download: 'listening.json' }));
    link.href = URL.createObjectURL(new Blob([JSON.stringify(scores, null, 2)], { type: 'application/json' }));
    link.click();
    URL.revokeObjectURL(link.href);
  });
})();
