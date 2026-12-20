# The song

Made with Otomancer's own Factory Patches, no sample and no outside material. Key C major / A minor, 116 BPM, 48 bars.

- `breathing-vault`: drone under everything, its own Pattern (gain 0.5, fade in 8 s, fade out 6 s)
- `glacier-pad`: chords Am F C G from bar 3 (gain 0.6, fade out 3 s)
- `midnight-chandelier`: eighth-note arpeggio of the chords, from bar 3 (gain 0.9, fade out 4 s)
- `hollow-log-drummers`: percussion: its own sequence Pattern (116 BPM), bars 5 to 40 (gain 0.38)
- `rubber-bass`: bass groove on the roots of the chords, bars 9 to 40 (gain 1.2)
- `foundation-rumble`: sub bass holding the roots, bars 9 to 40 (gain 0.45)
- `pressure-break`: risers into bars 17 and 41 (gain 0.4)
- `lone-valley-whistle`: melody, bars 17 to 32 (gain 1.2)

Rebuild: `pnpm build:native && pnpm site:song`. Each stem is rendered with seed 0 at 48 kHz from `<slug>.txt` and is reproducible bit for bit; the mix and the AAC encode are ffmpeg's.
