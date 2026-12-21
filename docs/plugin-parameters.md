# Plugin host parameters

The Plugin shows six parameters to its Plugin host. **Their ids are permanent**: a DAW project stores automation by id, so an id is never renumbered, reused or removed, and a new parameter takes the next free id. `plugin/tests/plugin_test.cpp` pins the table below, and the ids live in `ParamId` (`plugin/src/instrument.h`).

| Id | Name | Module | Range | Default | MIDI CC | Meaning |
| --- | --- | --- | --- | --- | --- | --- |
| 0 | Macro 1 | Macros | 0..1 (shown as %) | 0 | 16 (default; learnable) | Position of the current Patch's Macro 1 |
| 1 | Macro 2 | Macros | 0..1 | 0 | 17 | Macro 2 |
| 2 | Macro 3 | Macros | 0..1 | 0 | 18 | Macro 3 |
| 3 | Macro 4 | Macros | 0..1 | 0 | 19 | Macro 4 |
| 4 | Morph position | Morph | 0..1 | 0 | 20 | The Morph position |
| 5 | Output volume | Output | -60..+6 dB | 0 dB | none | Gain after the Engine; -60 dB is silence |

All six are automatable and none is stepped.

## Behaviour

- **Macros.** The host's value is the Macro's position. It wins over the position stored in a Patch: loading a Patch keeps the host's Macro positions, except choosing a Factory Patch in the host's preset browser, which sets them to the Patch's own ([Plugin presets](plugin-presets.md)). Moves are smoothed by the core as always. The name shown for a Macro is the current Patch's Macro name when the Plugin host supports renaming parameters (it offers the CLAP params extension, so the Plugin can ask it to rescan); otherwise, and for an empty name, it is "Macro 1" to "Macro 4". The id never changes with the name. `setMacroNames` in `plugin/src/plugin.h` does it, and restoring a project's state calls it with the saved Patch A's names.
- **Morph position.** It does nothing while Morph is not engaged, and automation never engages or leaves Morph. Engaging Morph is not a host parameter.
- **Morph position and engaging.** The parameter's value is kept while Morph is off. The core starts an engaged Morph at position 0, so the Instrument applies the parameter's value when it engages Morph (`setMorphEngaged`, and restoring a project's state); the window's Morph controls only send the engagement and the position, so the parameter's value is the position the window shows ([Plugin window](plugin-window.md#morph)). A Macro moved in the window is a host parameter move: the Plugin tells the host with a begin-gesture event, a value event per move and an end-gesture event when the control is let go (not after a time, unlike a CC), so the DAW records it; an automation or CC move reaches the window, which does not send it back ([Plugin window](plugin-window.md)).
- **Output volume.** A gain applied to the Engine's output, not part of any Patch. It moves to a new value over 10 ms for a full-scale change, so that automation does not click. At 0 dB the output is bit-identical to the Engine's.
- **MIDI CCs.** The CCs bound to the Macros and the Morph position (CC 16-20 until the user learns others, [Plugin settings and MIDI learn](plugin-midi.md)) move the parameters (value over 127) with pickup, whether or not a window is open, and the Plugin tells the host, as a begin-gesture event, a value event at the CC's sample and, once the CC has been still for 300 ms, an end-gesture event, so the DAW records the move when its automation is writing. A CC the pickup ignores (the controller has not yet crossed the parameter's value, or the Morph position CC while Morph is not engaged) tells the host nothing. The host's own automation values are applied and never sent back, and they re-arm the pickup. The Plugin applies the host's automation and the CCs in the order of their sample position and keeps the last value; a DAW in read mode sends its value for the parameter at every block where the lane has one, so the lane wins over a CC the moment it speaks. The end of a gesture is sent at the first process call after the 300 ms, so a host that stops calling process leaves it open.
- **State.** The Plugin saves the six values with the rest of the instance's state, and restores them (with no glide) when the project is reopened: see [Plugin state](plugin-state.md).
