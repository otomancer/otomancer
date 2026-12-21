# Input mapping — v1

Status: decided by *MIDI and computer-keyboard mapping*. Terms follow `CONTEXT.md`. This document belongs to the `input` module in [Application architecture v1](architecture.md#input-layer). It fixes the mapping from MIDI, the on-screen keyboard and the computer keyboard to the app's normalized events, and every keyboard shortcut. The rule for when keys play notes and when they type stays in [UI v1](ui.md#computer-keyboard-and-focus).

## MIDI

### Access and devices

- **Permission on a gesture.** The app never calls `requestMIDIAccess()` at start-up on a first visit. An "Enable MIDI" button in Settings › MIDI and next to the keyboard asks for access. If `navigator.permissions.query({ name: 'midi' })` already reports `granted`, the app reconnects silently at start-up. Firefox needs its generated site-permission add-on, and Safari has no WebMIDI. Where MIDI is unavailable, the Enable button, the Learn buttons and the MIDI indicator are hidden.
- **Devices.** By default the app listens to every connected input, merged into one stream. Settings can restrict it to one device, the existing "preferred MIDI device" setting. Hot-plugged devices join automatically.
- **Channels.** Omni: every channel is accepted. There is no channel filter in v1.
- **Indicator.** A MIDI indicator sits in the top bar next to the keyboard-focus indicator. It shows the device name, "n devices" or "no MIDI", and an activity LED that blinks on every incoming message. Clicking it opens Settings › MIDI.
- **Connect and disconnect.** Connecting or disconnecting a device shows a toast. On disconnect, notes still held from that device get a note off.

### Fixed messages

These are not learnable:

| Message | Effect |
|---|---|
| Note on / note off | Note with velocity, linear curve, no curve setting |
| Pitch bend | Pitch bend; the range comes from the Patch's `voice.bendRange` |
| CC 1 | Mod wheel (the `mod-wheel` modulation source) |
| CC 64 | Sustain pedal; down at ≥ 64 |
| CC 120 (All Sound Off), CC 123 (All Notes Off) | `allNotesOff` only. This is not Panic: the Pattern and Latch are left as they are |

Everything else is ignored unless a learned binding claims it. That covers aftertouch, program change, CC 7, CC 11, NRPN, 14-bit CC pairs, MIDI clock and sysex.

### Bindings and MIDI learn

- **Targets.** There are five fixed targets: Macro slots 1–4 and the Morph position.
- **Default map.**

  | Target | CC |
  |---|---|
  | Macro 1 | 16 |
  | Macro 2 | 17 |
  | Macro 3 | 18 |
  | Macro 4 | 19 |
  | Morph position | 20 |

  These are the General Purpose controllers. They are also the fixed map for a future plugin or hardware build that has no learn UI.
- **Bindings are global.** They are app settings, not part of any Patch. In the Plugin they are one file per machine, heard and applied by the instance with the window closed ([Plugin settings and MIDI learn](plugin-midi.md)).
- **Bindings are keyed by CC number alone**, so a binding matches on any channel and any device.
- **One to one.** A CC drives one target and a target has one CC. Learning a CC that is already bound moves it to the new target, and a toast says so ("CC 16 moved from Macro 1 to Morph").
- **Reserved CCs.** CC 1, CC 64 and CC 120–127 cannot be learned. If the armed target receives one, a message explains why.
- **Learn flow.**
  - Where it starts:
    - in Perform mode, a "Learn" button under each Macro knob and under the Morph crossfader;
    - in Generate mode, the Macro knob's menu.
  - Learn arms the target, which pulses. The first non-reserved CC received binds to it.
  - Esc or a second click cancels. Only one target can be armed at a time.
  - A bound target shows its CC ("CC 16") under the knob or crossfader.
  - Settings › MIDI lists the five targets with their CCs, a "×" to clear each one, and "Reset to defaults".
- **Resolution.** Bindings use 7-bit CCs (128 steps) in v1. The core smooths Macro positions and the Morph position at control rate, so steps do not zipper.

### Pickup

A Macro position comes from the Patch when it loads. The Morph position starts at 0 when Morph is engaged. The physical controller is therefore usually somewhere else, so every bound CC uses **pickup**:

- the app ignores the CC until the controller crosses the target's current value. From then on the CC drives the target directly;
- until pickup, the knob shows a ghost marker at the controller's position;
- pickup applies to every binding. Neither a setting nor a fresh learn turns it off;
- pickup is re-armed whenever the target's value changes by any other means: a Patch load, an undo, the mouse, or a Morph engage.

A CC bound to the Morph position is ignored while Morph is not engaged. It never engages Morph by itself. While Morph is engaged, a Macro CC moves the one position shared by both sides, as [Patch schema v1, Morph](patch-schema.md#morph) defines.

## Holding notes: keys, sustain pedal and Latch

A note is held by any of three things:

- the key that is physically down (MIDI, on-screen or computer keyboard);
- the sustain pedal;
- **Latch**.

The note is released only when none of them holds it any more.

- **Sustain pedal.** It behaves in the standard way. While it is down, released keys keep sounding, and lifting it releases them.
- **Latch.** It works in every Pattern mode, with one meaning: released keys stay held until a new key is pressed after all keys were released, and that key starts a fresh set.
  - With `arp` or `sequence`, the held set is the Note set.
  - With `off` or `drone`, Latch simply holds the played notes, which gives the computer keyboard, with no pedal, a hold.
  - Turning Latch off releases latched notes, except those still held by a key or the pedal.
- Latch is runtime state, not part of the Patch (see [Patch schema v1, Pattern](patch-schema.md#pattern)).

## Computer keyboard

This section is about the web app. In the Plugin the computer keyboard plays no notes and has no shortcuts: its keys belong to the Plugin host, except while a text field has focus ([Plugin window](plugin-window.md#keyboard)).

### Note keys

Note keys are matched by `KeyboardEvent.code`, the physical position. The note layout is therefore the same on US, Italian, French AZERTY, German QWERTZ, Spanish, Japanese JIS and Chinese keyboards. The layout is the classic two-row tracker layout:

| Row | Keys (US labels) | Notes at the default octave |
|---|---|---|
| Lower | `Z S X D C V G B H N J M , L . ; /` | C3–E4 |
| Upper | `Q 2 W 3 E R 5 T 6 Y 7 U I 9 O 0 P [ = ]` | C4–G5 |

- The two rows overlap by one octave.
- The octave offset shifts both rows by one octave per step. It ranges from −4 to +4 relative to the default (C4 = MIDI 60), which keeps every key inside MIDI notes 0–127: the lowest key reaches C−1 (0) and the highest G9 (127). One offset is shared with the on-screen keyboard (see below) and is persisted as a setting.
- Key repeat (`event.repeat`) is ignored.
- Velocity is fixed. A "Vel" control next to the on-screen keyboard sets it (default 100). It is persisted as a setting.

### Shortcuts

| Key | Action |
|---|---|
| Space | Pattern Play/Stop |
| Enter | Prompt: opens the Prompt sheet in Perform mode, focuses the composer in Generate mode |
| Esc | Closes or cancels in layers, innermost first: Prompt sheet or text field → armed MIDI learn → armed Macro (🎯) |
| `-` (`Minus`) | Switch between Generate mode and Perform mode |
| `1` (`Digit1`) | Latch on/off |
| ↑ / ↓ | Octave +1 / −1 |
| ← / → | Previous / next Patch in the Library under the rail's active filter, in both modes, like Perform mode's ◀ ▶. Refused while Morph is engaged, with "Leave or Capture Morph first" |
| Ctrl/⌘+Z, Ctrl/⌘+Shift+Z, Ctrl+Y | Undo / redo |
| Shift+Backspace | Panic |

- **Which keys are used.** Shortcuts use only keys that are not note keys. These keys stay unassigned in v1: `` ` ``, `4`, `8`, `'`, `\`, `A`, `F`, `K`.
  - `` ` `` (`Backquote`) is 半角/全角, the IME toggle, on JIS keyboards.
  - `\` moves between ANSI, ISO and JIS keyboards.
- **Keys not used.** Tab keeps its normal job of moving focus, for accessibility. "/" is a note key. The browser reserves Shift+Esc (Chrome's task manager), Ctrl+1…9 and ⌘M.
- **No shortcut in v1** for Capture, tempo or tap tempo.
- **Default scrolling and form behaviour is suppressed.** When keys go to notes, the app calls `preventDefault` on every note key and shortcut, so ↑/↓ and Space never scroll the page.

### Panic

Panic does three things:

- it sends `allNotesOff`, which silences voices, sustained notes and latched notes;
- it stops the Pattern;
- it turns Latch off.

Pitch bend and mod wheel stay where the physical controller left them. Panic has a button in the keyboard area in both modes, plus the shortcut Shift+Backspace.

### Focus on non-text controls

[UI v1](ui.md#computer-keyboard-and-focus) decides when keys type and when they play. This section adds how keys behave around controls that are not text fields:

- **After a mouse click or a touch**, the control (slider, select, button) gives up focus, so keys go straight back to notes and shortcuts.
- **A control reached with Tab** (`:focus-visible`) keeps the keys that are standard for it: arrows, Space, Enter, PageUp/PageDown, Home/End. Note keys still play notes.
- **In text fields** (text inputs, textareas, contenteditable), keys always type.

### Layout labels and IME

- **Matching by `code`.** Note keys and unmodified shortcuts are matched by `code`, the physical position.
- **Matching by `key`.** Ctrl/⌘ shortcuts are matched by `key`, so on AZERTY undo is the key labelled Z.
- **Labels.** Labels shown to the user come from `navigator.keyboard.getLayoutMap()` where it exists, which is Chromium. Elsewhere they fall back to US labels. The labels appear on the on-screen keys, in tooltips and in the key map.
- **IME.** A keydown that arrives during an IME composition (`isComposing`) is ignored.
- **Key map.** A ⌨ button next to the keyboard opens an overlay with the full map. It has no shortcut.

### Held notes on mode switch and focus loss

- **Mode switch.** Switching mode never releases notes. Held and latched notes keep sounding.
- **Focus loss.** This covers window blur, `visibilitychange` to hidden, and the keys switching from "keys → notes" to "keys → typing". Every note held **by the computer keyboard** gets a note off, because its keyup will never arrive. MIDI-held, pedal-held and latched notes are left alone.

## On-screen keyboard

- **Range.** It shows 2 octaves in Generate mode and 3 in Perform mode, starting at the shared octave offset. Its octave −/+ buttons and ↑/↓ change the same value.
- **Velocity.** It comes from the vertical click position on the key: softer at the top, louder at the bottom.
- **Labels.** Each on-screen key shows the computer-keyboard key that plays it. A setting hides the labels.
- **Mod wheel.** In Perform mode a mod wheel sits next to the keyboard ([UI v1](ui.md#perform-mode)).

## Settings added

These join the settings store ([architecture](architecture.md#settings)):

- the octave offset;
- the computer-keyboard velocity;
- whether on-screen key labels are shown;
- the MIDI device filter (the existing "preferred MIDI device" setting) and the bindings (existing).

## Not in v1

- Program change, for example to step through the Library.
- 14-bit CC and NRPN.
- A MIDI channel filter.
- Velocity curves.
- Learnable targets other than the five above, such as Play/Stop or Latch on a note or CC.
- Shortcuts for Capture and tempo, and tap tempo.
