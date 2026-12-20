# Release checklist

The procedure of the v1 release (ticket 35), for the next one. Nothing here changes the product.

1. **Evaluation.** A full run with blind listening on **every curated model** ([When evaluation runs](testing.md#when-evaluation-runs)). If `contractVersion` changed after the last run, that run no longer covers the release: run again or do not ship it. The committed report is the only source of any figure quoted in the README, the release notes or the site.
2. **Clean checkout.** `pnpm install --frozen-lockfile` and the whole of `pnpm build` on the commit to be tagged, with the pinned Node 26, pnpm 10 and Emscripten 7.0.5. CI on that commit is green.
3. **Freeze.** Slugs of `content/factory-set.json` with `freezeOnRelease: true` stay as they are; a new slug is added for a changed sound ([Factory Patches, Content files](factory-patches.md#content-files)). `schemaVersion` and `contractVersion` in the tag are the ones of the evaluation run.
4. **Version and notes.** Version number, a tag on `main`, `CHANGELOG.md` (what it is, what is untested), the README status line.
5. **Deploy** to Cloudflare Pages at https://otomancer.app. Pushing the tag `vX.Y.Z` runs `.github/workflows/deploy.yml`, which builds `web/dist` (`pnpm build:web`) and publishes it with the headers of `web/public/_headers`. One-time setup: the Pages project `otomancer` (direct upload), the custom domain `otomancer.app` on it, and the repository secrets `CLOUDFLARE_API_TOKEN` (Pages edit only) and `CLOUDFLARE_ACCOUNT_ID`. On the deployed URL check:
   - the page carries the CSP of [Privacy](privacy.md#site-hardening) with no relaxation, and `frame-ancestors` as an HTTP header if the host allows it;
   - `otomancer_core.wasm` is served as `application/wasm`, and the audio worklet loads;
   - Init plays a note; a Factory Patch loads; Settings saves a key in the browser; a real Generation with a real key works end to end; export, import and a share link round-trip;
   - the README's claim about offline use is still true (the app has no service worker: it needs one load with a network).
6. **Browsers.** The documented minimum browsers by hand on the deployed URL: sound, MIDI where supported, share link, export and import. List the results in the release notes.
7. **Hardware.** The README and `docs/` claim nothing about the Daisy unless ticket 32's figures are recorded.
