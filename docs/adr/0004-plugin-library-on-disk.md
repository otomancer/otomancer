# The Plugin's Library lives in files on disk, not in the webview

Status: accepted

The Plugin's UI is the web app in an embedded webview, but its Library is not kept in the webview's IndexedDB. A webview's storage is keyed by default to the executable of the Plugin host, so Bitwig and Reaper would each see a different, empty Library. Sharing one data folder between processes is undocumented for WebKitGTK and WKWebView, and an entry saved in one instance must appear at once in the others. So the native side keeps the Library as one JSON file per Library entry in a per-user folder for each OS (for example `~/.local/share/Otomancer/Library`). The UI reaches it through the webview bridge as a second storage backend of the `library` module, beside IndexedDB for the web app. The native side tells every instance when the folder changes: directly within one process, and by watching the folder across processes.

## Considered options

- **IndexedDB with a fixed data folder per OS**: it reuses the web storage unchanged, but cross-process sharing is unverified on two of three platforms, and the live updates between instances would have to be built anyway.

## Consequences

- The Library can be backed up and inspected as plain files, and could later be offered to the Plugin host's preset browser.
- Settings (a JSON file) live in the same per-user folder. API keys go to the OS keychain (libsecret, Credential Manager, the login Keychain on macOS), with a file readable only by the user as the fallback where no usable keychain runs (Linux without a keyring, macOS where the Keychain cannot be used); never a fallback after a keychain that was there and refused, and none on Windows.
- The layout, the bridge messages and how changes reach the other instances are in [Plugin window, Library](../plugin-window.md#library). Within one process the instances are told by the same watch of the folder as across processes, not by a separate direct call: one mechanism, no case where a second Plugin host is told differently from a second instance.
