# In the Plugin, the native instance owns the state; the UI is a view

Status: proposed

[Application architecture](../architecture.md) makes the app (TypeScript `state`) the source of truth for the current Patch, the Morph state and the Macro positions, with the core as a renderer. That holds in the web app, where the UI is always there. In the Plugin the UI is usually closed: the Plugin host restores state, plays automation, sends MIDI CCs and loads presets from its browser with no webview open. So in the Plugin the native instance owns Patch A and B (with their JSON), the Morph state and the Macro positions. The UI, while open, receives the state when it opens and every later change, and sends its own edits to the instance through the Plugin's EngineHost. The rule becomes: the source of truth is whoever hosts the core: the app on the web, the instance in the Plugin.

## Considered options

- **A handover**, with TypeScript owning the state while the UI is open and the instance while it is closed: two owners, and a fragile handover when automation or a host preset load arrives as the window opens.

## Consequences

- The `state` module must accept changes from outside (a Plugin host preset, automation, a MIDI CC) through EngineHost. In the web app none arrive.
- MIDI learn bindings and pickup run natively in the Plugin, from the per-machine settings, because no UI may be open.
- The UI's undo stack is not state: while the window is closed the instance keeps it as opaque text in memory, for the next window, and never saves it in the project ([Plugin window, Editor and undo](../plugin-window.md#editor-and-undo)).
