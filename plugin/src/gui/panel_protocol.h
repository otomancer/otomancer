// The macOS window's pure decisions, apart from AppKit so that every OS tests them (docs/plugin-window.md, macOS). On macOS no process
// can put a view inside another process's window, so the window is a borderless panel in the helper process, kept over the Plugin host's
// view: the Plugin tells the helper where the view is on the screen (`frame`), whether the panel may be shown (`show`, `hide`), and the
// helper keeps the panel directly above the host's window in the screen's order.
#pragma once
#include <optional>
#include <string>
#include <string_view>
#include <vector>

namespace otomancer::panel {

// Where the host's view is on the screen, in the points of the screen (Cocoa: the origin is the bottom left of the main display), the
// number of the host's window and its level. The panel takes the level, so that it is ordered among the host's windows and above no other
// program's.
struct Frame {
  int x, y, width, height;
  int window;
  int level;
};

std::string formatFrame(const Frame& frame);  // "frame X Y W H WINDOW LEVEL\n"
// Nothing but a well-formed frame: six whole numbers, a size from 1 to 16384.
std::optional<Frame> parseFrame(std::string_view line);

// What the Plugin can see of the host's window, in the Plugin host's own process.
struct HostWindowState {
  bool windowVisible;   // on the screen at all (not closed, not hidden with its application)
  bool miniaturized;
  bool viewHidden;      // the Plugin's view, or one of its ancestors, is hidden (the host closed the editor without destroying it)
  bool onActiveSpace;
  bool modalOpen;       // the application is in a modal session (a dialog that blocks the host)
  bool sheetOpen;       // a sheet hangs from the window
};
// Why the panel must not be on the screen, or "" when it may be. The text is for the log. The panel is not hidden because the host is not
// the active application: a host may keep its plugins in a process that never is, and a panel ordered above the host's window is under
// whatever another program has in front of it anyway.
const char* hiddenBecause(const HostWindowState& state);

// The screen's windows, front to back (their numbers). The panel has to be put back directly above the host's window when it is below it
// (the host's window was brought to the front) or not on the screen; a panel above it stays, so a dialog of the host in front of both is
// not covered. False when the host's window is not on the screen: there is nothing to be above.
bool panelNeedsReorder(const std::vector<int>& frontToBack, int hostWindow, int panelWindow);

// A rectangle on the screen, in any one coordinate system (the caller uses one for all of them).
struct Rect {
  double x, y, width, height;
};
// Whether `rect` is hidden by the rectangles in `above` (the windows in front of it): every point of a 16 x 16 grid over it is inside one of them.
// A panel that the system calls occluded while this says no is not under anything the user could name: it is stuck, and is put back (docs/
// plugin-window.md, macOS, Switching to another program and back). A grid, not an exact union: an uncovered sliver may be missed, and then
// the panel is taken for covered, which only means no recovery is tried.
bool isCoveredBy(const Rect& rect, const std::vector<Rect>& above);

// A window on the screen as the system lists it (numbers, owner process, layer, bounds, alpha: no title, no name).
struct ScreenWindow {
  int number = 0, pid = 0, layer = 0;
  Rect bounds{0, 0, 0, 0};
  double alpha = 1;
};
// Whether the host's window is in the screen's list: the panel is not ordered before it is (the host's window is not yet on the active Space
// when another program's full-screen Space is going away: a panel ordered then is left on the other Space, and stays "visible" there).
bool hostIsOnScreen(const std::vector<int>& frontToBack, int hostWindow);
// The panel is "visible" for AppKit and not where the user is: the host's window is on the screen and the panel is not in the list, or not on
// the active Space. Nothing covers it; it is stuck, and is never taken for covered.
bool panelIsStranded(const std::vector<int>& frontToBack, int hostWindow, int panelWindow, bool panelOnActiveSpace);
// The rectangles of the windows in front of the panel that may cover it: none when the panel is not in the list (a panel that is not on the
// screen is covered by nothing); not the helper's own, not the host's, not a transparent one, and not a system window (layer 20 and above:
// the Dock, the menu bar and its items, the status windows and what a full-screen Space of another program lists in front).
std::vector<Rect> coveringRects(const std::vector<ScreenWindow>& frontToBack, int panelWindow, int ownPid, int hostPid);

// The recovery of a panel that stays occluded with nothing over it, in stages (1 reorder, 2 a fresh panel, 3 the Plugin restarts the helper).
// `occludedMs` is how long it has been occluded without a break, `sinceLastMs` how long ago the last stage was (a large number: none yet),
// `attempts` how many stages were done in this stretch. A stage a second after the one before; after the third, none (the helper gives up
// until the next hide or show), so there is no busy reordering and no endless retry.
bool shouldTryRecovery(long occludedMs, long sinceLastMs, int attempts);
// The stage count comes back to nought only after the panel stayed visible for this long: a panel that flips between occluded and visible
// goes on through the stages instead of starting them again.
bool recoveryCountResets(long visibleMs);
// Why no stage may be done now, or "": the panel has the keys or a text field wants them (a reorder would take them from it), a file dialog is
// open (it is above the host's window and must stay), the display is asleep (nothing is occluded, nothing can be seen).
std::string recoveryBlockedBy(bool panelIsKey, bool textFieldWantsKeys, bool fileDialogOpen, bool displayAsleep, bool screenLockedOrSaver);
// How many stages may be done. A panel that is in the screen's list but not on the active Space (the host's window is on all Spaces) is helped
// by a reorder only: a fresh panel or a restart of the helper would not put it on a Space it is not on.
int recoveryStagesAllowed(bool panelListedButOffTheActiveSpace);
// A host window that stays out of the screen's list this long (ms) while the panel is wanted: the panel is ordered above it as it was before the
// rule "not before the host is listed" (a host whose window the list never shows, as Reaper's might not, must not lose the panel for good).
bool hostAbsentTooLong(long ms);

// ---- Following the host's window while it is moved (docs/plugin-window.md, macOS, Following the host's window) ----
// The Plugin tells the helper where the view is on every tick, and a move of the host's window is seen there one tick late, and one hop
// between processes later. While the host's window moves the helper reads that window's bounds itself (the screen's window list, no
// permission needed for bounds) and keeps the offset between the window and the view. Where the Plugin's frame and this disagree during a
// move, the host's window is the fresher: the Plugin's frame was read some milliseconds ago.

// A rectangle of the screen's window list (Quartz: the origin at the top left of the main display, y down, in points) in Cocoa's
// coordinates (the origin at the bottom left of the main display, y up). One formula for every display: the main display's height.
Rect flipToCocoa(const Rect& quartz, double mainDisplayHeight);

// The decisions of the following, in Cocoa coordinates, with time in milliseconds. The helper calls `onFrame` for each frame line of the
// Plugin and `onHostBounds` for each reading of the host window's bounds; both say where the panel is to be put (none: leave it).
class MoveFollower {
 public:
  // The Plugin's frame, and the host window's bounds read just now. The frame is taken as it is when the host's window stands still, when the
  // size of the window or of the frame changed (a resize: the Plugin's frame stays the authority), and the first time. During a move it is
  // old: the answer is the host's position and the offset.
  std::optional<Rect> onFrame(const Rect& frame, const Rect& host, long nowMs);
  // The host window's bounds. A change of position (size unchanged) puts the panel at the new position plus the offset and starts the
  // following; once the position stayed for `kStillMs`, the following ends, and the last frame of the Plugin is the authority again.
  std::optional<Rect> onHostBounds(const Rect& host, long nowMs);
  // Whether the helper should go on reading the bounds at the display's rate: only while the window moves.
  bool active() const { return moving_; }
  void reset();

  static constexpr long kStillMs = 120;

 private:
  bool known_ = false, moving_ = false;
  Rect hostAnchor_{0, 0, 0, 0};  // the host's bounds when the offset was taken
  Rect panelAnchor_{0, 0, 0, 0};
  Rect lastHost_{0, 0, 0, 0};
  long lastMoveMs_ = 0;
  std::optional<Rect> pending_;  // the newest frame of the Plugin received during a move
};

// The helper's file dialog and the activation (docs/plugin-window.md, Images on macOS). `front` is the pid of the frontmost application, the
// helper counted as such when it is the active one; `previous` the one that was frontmost when the dialog opened (0: unknown).
// Whether the helper should go on asking for the activation: only while the user is still where the dialog was opened from.
bool shouldRetryActivation(int front, int helper, int previous);
// Who gets the activation when the dialog closes: nobody (0) if the helper no longer has it (the user went elsewhere, and is not pulled back);
// otherwise the application it was taken from, or the Plugin host when that is not known.
int activationHandback(int front, int helper, int previous, int host);

}  // namespace otomancer::panel
