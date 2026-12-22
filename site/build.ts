// Builds the showcase site: site/dist/index.html + assets. No dependencies, no network.
//   node site/build.ts
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';
import { text, type Lang } from './text.ts';

const root = fileURLToPath(new URL('../', import.meta.url));
const site = join(root, 'site');
const dist = join(site, 'dist');
export const APP_URL = 'https://otomancer.app/';
export const REPO_URL = 'https://github.com/otomancer/otomancer';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

interface Factory { slug: string; name: string; prompt: string; explanation: string; share: string; n: number }

/** The share fragment of docs/library.md#share-via-url: `p1.` + base64url(deflate-raw(Patch JSON)). */
const shareLink = (patch: unknown): string => APP_URL + '#p1.' + deflateRawSync(JSON.stringify(patch)).toString('base64url');
const hash = (s: string) => [...s].reduce((h, c) => (Math.imul(h, 31) + c.charCodeAt(0)) >>> 0, 7);

function factory(lang: Lang): Factory[] {
  const dir = join(root, 'content/factory');
  const slugs = readdirSync(dir).filter((f) => f.endsWith('.json') && f !== 'init.json').map((f) => f.slice(0, -5)).sort();
  void lang; // English only for now; the per-language overlays of content/factory/i18n would be read here
  return slugs.map((slug, i) => {
    const d = JSON.parse(readFileSync(join(dir, `${slug}.json`), 'utf8'));
    return { slug, name: d.patch.name, prompt: d.provenance.prompt, explanation: d.provenance.explanation, share: shareLink(d.patch), n: i + 1 };
  });
}

/** A small generated glyph per Patch: a rose curve whose petals, copies and colour come from the slug. Decorative. */
function glyph(slug: string, size = 56): string {
  const h = hash(slug);
  const k = 2 + (h % 5), copies = 2 + ((h >>> 3) % 5), twist = ((h >>> 6) % 7) / 7;
  const paths: string[] = [];
  for (let c = 0; c < copies; c++) {
    const rot = (c / copies) * Math.PI * (1 + twist);
    const d: string[] = [];
    for (let i = 0; i <= 180; i++) {
      const a = (i / 180) * Math.PI * 2, r = 0.9 * Math.cos((k * a) / (1 + (h % 3)) + c * 0.4);
      d.push(`${i ? 'L' : 'M'}${(50 + 44 * r * Math.cos(a + rot)).toFixed(1)} ${(50 + 44 * r * Math.sin(a + rot)).toFixed(1)}`);
    }
    paths.push(`<path d="${d.join('')}"/>`);
  }
  // `color` is a presentation attribute, not a style attribute: the page's CSP allows no inline styles.
  return `<svg class="glyph" width="${size}" height="${size}" viewBox="0 0 100 100" aria-hidden="true" fill="none" stroke="currentColor" color="hsl(${(h * 7) % 360} 95% 65%)">${paths.join('')}</svg>`;
}

function page(lang: Lang): string {
  const t = text[lang];
  const patches = factory(lang);
  const has = (p: string) => existsSync(join(site, 'assets', p));
  const shots = t.shots.filter((s) => has(`shots/${s.file}`));
  const song = has('song/song.m4a');
  // The screenshot shown at the top, before the demo; the others follow below in their order.
  const top = shots.find((x) => x.file === 'variations.png') ?? shots[0];
  const rest = shots.filter((x) => x !== top);
  const img = (s: (typeof shots)[number]) => `<img src="assets/shots/${s.file}" alt="${esc(s.alt)}" width="${s.w}" height="${s.h}" loading="lazy">`;
  return `<!DOCTYPE html>
<html lang="${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src 'self'; media-src 'self'; style-src 'self'; script-src 'self'; base-uri 'none'; form-action 'none'">
<title>${esc(t.title)}</title>
<meta name="description" content="${esc(t.description)}">
<link rel="icon" href="assets/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="assets/style.css">
</head>
<body>
<canvas id="field" aria-hidden="true"></canvas>
<div class="cols">
<aside>
  <h1>Otomancer</h1>
  <p class="lead">${esc(t.lead)}</p>
  <p><a class="line" href="${APP_URL}">${esc(t.openApp)} →</a></p>
  <p class="small">${esc(t.heroNote)}</p>
  <ol class="index"><li><a href="#song">00 ${esc(t.navListen)}</a></li><li><a href="#presets">01 ${esc(t.navPatches)}</a></li><li><a href="#how">02 ${esc(t.navHow)}</a></li><li><a href="#needs">03 ${esc(t.navNeeds)}</a></li><li><a href="#plugin">04 ${esc(t.navPlugin)}</a></li><li><a href="#open">05 ${esc(t.navOpen)}</a></li>${rest.length ? `<li><a href="#screens">06 ${esc(t.navScreens)}</a></li>` : ''}</ol>
  <p class="small"><button id="reseed" type="button" hidden>${esc(t.newPattern)} ↻</button> <span id="seedv"></span></p>
</aside>
<main>
${top ? `<figure class="hero-shot">${img(top).replace(' loading="lazy"', '')}</figure>` : ''}
<section id="song">
  <h2>00 — ${esc(t.songTitle)}</h2>
  ${song ? `<audio controls preload="none" src="assets/song/song.m4a"></audio>
  <p class="small">${esc(t.songNote)}</p>` : `<p class="small">${esc(t.songSoon)}</p>`}
</section>
<section id="presets">
  <h2>01 — ${esc(t.presetsTitle)}</h2>
  <p class="small">${esc(t.presetsIntro)} ${esc(t.glyphNote)}</p>
  <table><tbody>
${patches.map((p) => `    <tr>
      <td class="g">${glyph(p.slug)}</td>
      <td class="n"><span class="num">${String(p.n).padStart(2, '0')}</span> ${esc(p.name)}<br><span class="prompt">“${esc(p.prompt)}”</span>
        <details><summary>${esc(t.explanation)}</summary><p>${esc(p.explanation)}</p></details></td>
      <td class="a"><audio controls preload="none" src="assets/clips/${p.slug}.m4a" aria-label="${esc(t.listen)}: ${esc(p.name)}"></audio></td>
      <td class="l"><a href="${esc(p.share)}">${esc(t.playInApp)}</a></td>
    </tr>`).join('\n')}
  </tbody></table>
</section>
<section id="how">
  <h2>02 — ${esc(t.howTitle)}</h2>
  <ol class="steps">
${t.steps.map((s) => `    <li><h3>${esc(s.title)}</h3><p>${esc(s.body)}</p></li>`).join('\n')}
  </ol>
  <ul class="features">
${t.features.map((f) => `    <li><strong>${esc(f.title)}</strong> ${esc(f.body)}</li>`).join('\n')}
  </ul>
</section>
<section id="needs">
  <h2>03 — ${esc(t.needsTitle)}</h2>
  <p>${esc(t.needsBody)}</p>
  <h2 id="privacy">${esc(t.privacyTitle)}</h2>
  <p>${esc(t.privacyBody)}</p>
</section>
<section id="plugin">
  <h2>04 — ${esc(t.pluginTitle)}</h2>
  <p>${esc(t.pluginIntro)}</p>
  <ul class="features">
${t.pluginFeatures.map((f) => `    <li><strong>${esc(f.title)}</strong> ${esc(f.body)}</li>`).join('\n')}
  </ul>
  <p>${esc(t.pluginStatus)}</p>
  <p>${esc(t.pluginInstall)}</p>
  <p>${esc(t.pluginPrivacy)}</p>
  <p><a href="${REPO_URL}#plugin">${esc(t.pluginMore)}</a>.</p>
</section>
<section id="open">
  <h2>05 — ${esc(t.openTitle)}</h2>
  <p>${esc(t.openBody)} <a href="${REPO_URL}">${esc(t.repo)}</a>.</p>
</section>
</main>
</div>
${rest.length ? `<section id="screens" class="screens">
  <h2>06 — ${esc(t.navScreens)}</h2>
${rest.map((s) => `  <figure>${img(s)}<figcaption>${esc(s.caption)}</figcaption></figure>`).join('\n')}
</section>` : ''}
<footer><p><a class="line" href="${APP_URL}">${esc(t.openApp)} →</a></p><p class="small">${esc(t.footer)}</p></footer>
<script src="assets/player.js" defer></script>
<script src="assets/field.js" defer></script>
</body>
</html>
`;
}

rmSync(dist, { recursive: true, force: true });
mkdirSync(dist, { recursive: true });
cpSync(join(site, 'assets'), join(dist, 'assets'), { recursive: true });
writeFileSync(join(dist, 'index.html'), page('en'));
cpSync(join(site, '_headers'), join(dist, '_headers'));
console.log('site/dist built');
