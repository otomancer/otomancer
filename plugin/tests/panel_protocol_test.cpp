// The macOS window's pure decisions (panel_protocol.h), tested on every OS: the lines the Plugin writes to the helper's panel, when the
// panel must not be on the screen, and when it has to be put back above the host's window.
#include <string>
#include <vector>

#include "check.h"
#include "panel_protocol.h"

using namespace otomancer::panel;

static HostWindowState visibleHost() { return {true, false, false, true, false, false}; }

static void testAFrameLineRoundTripsAndNothingElseIsAFrame() {
  const Frame f{-1440, 25, 960, 600, 4711, 3};
  const std::string line = formatFrame(f);
  CHECK(line == "frame -1440 25 960 600 4711 3\n");
  const auto back = parseFrame(line);
  CHECK(back && back->x == -1440 && back->y == 25 && back->width == 960 && back->height == 600 && back->window == 4711 && back->level == 3);
  CHECK(!parseFrame("frame 1 2 3\n"));                 // too few
  CHECK(!parseFrame("frame 1 2 3 4 5 6 7\n"));         // too many
  CHECK(!parseFrame("frame 1 2 0 4 5 6\n"));           // an empty panel
  CHECK(!parseFrame("frame 1 2 3 99999 5 6\n"));       // larger than any screen
  CHECK(!parseFrame("frame 1 2 3 x 5 6\n"));
  CHECK(!parseFrame("size 1 2\n"));
  CHECK(!parseFrame("{\"t\":1}\n"));
}

static void testThePanelIsHiddenOnlyForReasonsOfTheHostWindow() {
  CHECK(std::string(hiddenBecause(visibleHost())).empty());
  HostWindowState s = visibleHost();
  s.windowVisible = false;
  CHECK(std::string(hiddenBecause(s)) == "the host window is not on the screen");
  s = visibleHost();
  s.miniaturized = true;
  CHECK(std::string(hiddenBecause(s)) == "the host window is minimised");
  s = visibleHost();
  s.viewHidden = true;
  CHECK(std::string(hiddenBecause(s)) == "the Plugin's view is hidden");
  s = visibleHost();
  s.onActiveSpace = false;
  CHECK(std::string(hiddenBecause(s)) == "the host window is on another Space");
  s = visibleHost();
  s.sheetOpen = true;
  CHECK(std::string(hiddenBecause(s)) == "a sheet of the host window is open");
  s = visibleHost();
  s.modalOpen = true;
  CHECK(std::string(hiddenBecause(s)) == "a modal window of the host is open");
}

static void testThePanelIsPutBackAboveTheHostWindowOnlyWhenItIsBelow() {
  CHECK(!panelNeedsReorder({9, 7, 5, 3}, 5, 7));      // above the host window: a window of the host or of another program in between is kept above it
  CHECK(!panelNeedsReorder({7, 5, 3}, 5, 7));
  CHECK(panelNeedsReorder({5, 7, 3}, 5, 7));          // the host window was clicked to the front: the panel is below it
  CHECK(panelNeedsReorder({9, 5, 3}, 5, 7));          // the panel is not on the screen at all
  CHECK(!panelNeedsReorder({9, 8, 3}, 5, 7));         // the host window is not on the screen: nothing to be above
  CHECK(!panelNeedsReorder({}, 5, 7));
}

static void testAPanelIsCoveredOnlyWhenWindowsInFrontHideAllOfIt() {
  const Rect panel{100, 100, 800, 600};
  CHECK(!isCoveredBy(panel, {}));
  CHECK(isCoveredBy(panel, {{0, 0, 2000, 2000}}));             // another program's window over all of it
  CHECK(isCoveredBy(panel, {{0, 0, 500, 2000}, {500, 0, 1500, 2000}}));  // two windows side by side
  CHECK(!isCoveredBy(panel, {{0, 0, 500, 2000}}));             // half of it shows
  CHECK(!isCoveredBy(panel, {{150, 150, 700, 500}}));          // a frame of it shows
  CHECK(!isCoveredBy(panel, {{2000, 0, 100, 100}}));           // a window elsewhere
  CHECK(!isCoveredBy({0, 0, 0, 0}, {{0, 0, 2000, 2000}}));
}

// The owner's ui.log (Bitwig, Chrome in a full-screen Space of its own): the host window 486 and the panel 487, windows as number/pid/layer.
static void testAPanelIsNotOrderedBeforeTheHostWindowIsOnTheScreenAndAStrandedPanelIsNeverCovered() {
  const int host = 486, panel = 487, helper = 600, bitwig = 988;
  // At the show: "host window 486 NOT on the screen" (558/406/999 559/470/20 554/406/26 ...): the Space transition is going on.
  CHECK(!hostIsOnScreen({558, 559, 554}, host));
  CHECK(!panelNeedsReorder({558, 559, 554}, host, panel));
  CHECK(!panelIsStranded({558, 559, 554}, host, panel, true));  // nothing to judge while the host is not there
  // 300 ms after: the host is on the screen (front: 37 36 57 35 34 48 13, then 486) and the panel 487 is not.
  const std::vector<int> later = {37, 36, 57, 35, 34, 48, 13, 486};
  CHECK(hostIsOnScreen(later, host));
  CHECK(panelNeedsReorder(later, host, panel));
  CHECK(panelIsStranded(later, host, panel, true));
  CHECK(panelIsStranded({37, 487, 486}, host, panel, false));  // in the list but not on the active Space
  CHECK(!panelIsStranded({37, 487, 486}, host, panel, true));  // above the host: all is well
  const auto win = [](int n, int pid, int layer, Rect b) { ScreenWindow w; w.number = n; w.pid = pid; w.layer = layer; w.bounds = b; return w; };
  const Rect screen{0, 0, 1512, 982}, panelRect{0, 76, 1512, 849};
  const std::vector<ScreenWindow> stranded = {win(37, 472, 25, screen), win(36, 472, 25, screen), win(57, 533, 25, screen), win(35, 472, 25, screen),
                                              win(34, 472, 25, screen), win(48, 152, 24, screen), win(13, 470, 20, screen), win(486, bitwig, 3, panelRect)};
  CHECK(coveringRects(stranded, panel, helper, bitwig).empty());  // the panel is not on the screen: nothing covers it
  CHECK(!isCoveredBy(panelRect, coveringRects(stranded, panel, helper, bitwig)));
  // At the first occlusion line the panel is above the host, with Chrome's Space windows (layers 25, 26, 999, 20, 24: system windows) in front.
  const std::vector<ScreenWindow> space = {win(558, 406, 999, screen), win(559, 470, 20, screen), win(554, 406, 26, screen), win(472, 472, 25, screen),
                                           win(533, 533, 25, screen), win(406, 406, 24, screen), win(panel, helper, 3, panelRect), win(host, bitwig, 3, panelRect)};
  CHECK(coveringRects(space, panel, helper, bitwig).empty());  // system windows in front are not a cover
  CHECK(!isCoveredBy(panelRect, coveringRects(space, panel, helper, bitwig)));
  // A real cover: another program's ordinary window (layer 0) over the whole panel, in front of it; the host's own window is not one.
  std::vector<ScreenWindow> covered = space;
  covered.insert(covered.begin(), win(900, 472, 0, screen));
  CHECK(isCoveredBy(panelRect, coveringRects(covered, panel, helper, bitwig)));
  std::vector<ScreenWindow> hostAbove = {win(host, bitwig, 3, screen), win(panel, helper, 3, panelRect)};
  CHECK(!isCoveredBy(panelRect, coveringRects(hostAbove, panel, helper, bitwig)));  // the host's window over the panel is what a stuck panel looks like
  CHECK(!isCoveredBy(panelRect, coveringRects({win(901, 901, 0, screen), win(panel, helper, 3, panelRect)}, panel, helper, 901)));  // a window of the host's process
}

static void testAHostWindowThatNeverShowsInTheListStillGetsItsPanelAndAPanelOffTheActiveSpaceGetsOnlyAReorder() {
  CHECK(!hostAbsentTooLong(500));
  CHECK(!hostAbsentTooLong(2999));
  CHECK(hostAbsentTooLong(3000));
  CHECK(recoveryStagesAllowed(false) == 3);
  CHECK(recoveryStagesAllowed(true) == 1);  // listed, not on the active Space (a host window on all Spaces): the reorder, not a fresh panel or a restart
}

static void testARecoveryIsInThreeStagesALateOneASecondApartAndThenNoMore() {
  CHECK(!shouldTryRecovery(100, 100000, 0));   // occluded a moment: the host is reordering its windows
  CHECK(shouldTryRecovery(700, 100000, 0));
  CHECK(!shouldTryRecovery(1500, 500, 1));     // tried half a second ago
  CHECK(shouldTryRecovery(1800, 1000, 1));
  CHECK(shouldTryRecovery(3000, 1000, 2));
  CHECK(!shouldTryRecovery(900000, 900000, 3));  // three were done: no fourth, however long it lasts (until the next hide or show)
  CHECK(!recoveryCountResets(4000));           // a panel that flips back for a moment goes on through the stages
  CHECK(recoveryCountResets(5000));
}

static void testNoStageIsDoneWhileKeysAreHeldADialogIsOpenOrTheDisplayIsAsleep() {
  CHECK(std::string(recoveryBlockedBy(false, false, false, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(true, false, false, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, true, false, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, false, true, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, false, false, true, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, false, false, false, true)).empty());  // a locked screen or a screen saver: no restart of the helper
}

static void testTheActivationGoesBackToWhoHadItAndNeverPullsTheUserBack() {
  const int helper = 50, host = 10, other = 20, third = 30;
  // The host had it (Reaper): it goes back to the host.
  CHECK(activationHandback(helper, helper, host, host) == host);
  // Another program had it (Bitwig keeps plug-ins in a process that is not the active one): it goes back to that program, not to the host.
  CHECK(activationHandback(helper, helper, other, host) == other);
  // Not known who had it: the host.
  CHECK(activationHandback(helper, helper, 0, host) == host);
  CHECK(activationHandback(helper, helper, 0, 0) == 0);
  // The user went to another program while the dialog was open: nobody is pulled back.
  CHECK(activationHandback(third, helper, other, host) == 0);
  CHECK(activationHandback(host, helper, other, host) == 0);
  // The helper keeps asking for the activation only while the user is where the dialog came from.
  CHECK(shouldRetryActivation(other, helper, other));
  CHECK(!shouldRetryActivation(third, helper, other));    // the user switched to a third program
  CHECK(!shouldRetryActivation(helper, helper, other));   // it has it already
  CHECK(!shouldRetryActivation(other, helper, 0));        // unknown: no pulling
}


// ---- Following the host's window while it is moved (the helper reads its position itself) ----
static bool same(const Rect& a, double x, double y, double w, double h) { return a.x == x && a.y == y && a.width == w && a.height == h; }

static void testTheScreenWindowListIsFlippedToCocoaWithTheMainDisplaysHeight() {
  // Quartz: the origin at the top left of the main display, y down. Cocoa: the bottom left of the main display, y up.
  CHECK(same(flipToCocoa({100, 50, 960, 600}, 900), 100, 250, 960, 600));
  CHECK(same(flipToCocoa({0, 0, 1440, 900}, 900), 0, 0, 1440, 900));
  // A second display above the main one has negative Quartz y and Cocoa y above the main display's height.
  CHECK(same(flipToCocoa({10, -800, 400, 300}, 900), 10, 1400, 400, 300));
  // One to the left: negative x stays.
  CHECK(same(flipToCocoa({-1500, 20, 500, 400}, 900), -1500, 480, 500, 400));
}

// The host's window at (300, 200), 960x600, and the Plugin's view 0 right, 22 up from the window's bottom (a toolbar above is not the view):
// the panel at (300, 222), 960x578.
static const Rect kHost{300, 200, 960, 600};
static const Rect kPanel{300, 222, 960, 578};

static void testAFrameWhileTheHostStandsStillIsTakenAsItIs() {
  MoveFollower f;
  auto r = f.onFrame(kPanel, kHost, 0);
  CHECK(r && same(*r, 300, 222, 960, 578));
  CHECK(!f.active());
  // The view moved inside a window that did not (the host's own layout): the Plugin is right.
  r = f.onFrame({300, 240, 960, 560}, kHost, 1000);
  CHECK(r && same(*r, 300, 240, 960, 560));
}

static void testAMovingHostWindowPullsThePanelAlongWithItsOwnOffset() {
  MoveFollower f;
  f.onFrame(kPanel, kHost, 0);
  CHECK(!f.onHostBounds(kHost, 5));  // still: nothing to do
  const auto r = f.onHostBounds({316, 190, 960, 600}, 16);
  CHECK(r && same(*r, 316, 212, 960, 578));
  CHECK(f.active());
  const auto r2 = f.onHostBounds({340, 170, 960, 600}, 32);
  CHECK(r2 && same(*r2, 340, 192, 960, 578));
}

static void testAStalePluginFrameDuringAMoveDoesNotPullThePanelBack() {
  MoveFollower f;
  f.onFrame(kPanel, kHost, 0);
  f.onHostBounds({340, 170, 960, 600}, 16);
  // The Plugin read the view's position 16 ms ago and sends it: the host's window is further on now.
  const auto r = f.onFrame({316, 212, 960, 578}, {360, 150, 960, 600}, 20);
  CHECK(r && same(*r, 360, 172, 960, 578));  // the host's position and the offset, not the Plugin's old frame
  CHECK(f.active());
}

static void testWhenTheHostStopsThePluginsLastFrameIsTheAuthority() {
  MoveFollower f;
  f.onFrame(kPanel, kHost, 0);
  f.onHostBounds({340, 170, 960, 600}, 16);
  f.onFrame({340, 192, 960, 578}, {340, 170, 960, 600}, 20);
  CHECK(!f.onHostBounds({340, 170, 960, 600}, 60));   // not yet: a move may go on
  CHECK(f.active());
  const auto r = f.onHostBounds({340, 170, 960, 600}, 200);  // still for long enough
  CHECK(r && same(*r, 340, 192, 960, 578));
  CHECK(!f.active());
  // After that a frame is taken as it is again, and the offset is the new one.
  const auto r2 = f.onFrame({340, 200, 960, 570}, {340, 170, 960, 600}, 1200);
  CHECK(r2 && same(*r2, 340, 200, 960, 570));
  const auto r3 = f.onHostBounds({350, 170, 960, 600}, 1216);
  CHECK(r3 && same(*r3, 350, 200, 960, 570));
}

static void testAFrameOlderThanTheLastMoveIsNeverTheAuthority() {
  MoveFollower f;
  f.onFrame(kPanel, kHost, 0);
  f.onHostBounds({316, 190, 960, 600}, 16);
  f.onFrame({316, 212, 960, 578}, {316, 190, 960, 600}, 20);  // read before the window got further
  f.onHostBounds({340, 170, 960, 600}, 40);                   // it moved on, and no frame came after that
  CHECK(!f.onHostBounds({340, 170, 960, 600}, 200));           // the panel is not pulled back to the old frame
  const auto r = f.onHostBounds({350, 170, 960, 600}, 220);    // and the offset is the old one still
  CHECK(r && same(*r, 350, 192, 960, 578));
}

static void testTheOffsetSurvivesAMoveThatEndsWithoutAFrame() {
  MoveFollower f;
  f.onFrame(kPanel, kHost, 0);
  f.onHostBounds({340, 170, 960, 600}, 16);
  CHECK(!f.onHostBounds({340, 170, 960, 600}, 200));  // ended, no frame came: the panel is where host plus offset says
  const auto r = f.onHostBounds({360, 170, 960, 600}, 220);
  CHECK(r && same(*r, 360, 192, 960, 578));
}

static void testAResizeIsLeftToThePluginsFrame() {
  MoveFollower f;
  f.onFrame(kPanel, kHost, 0);
  // The window grew from its bottom left corner: its origin and its size changed. No following: the Plugin's frame decides.
  CHECK(!f.onHostBounds({280, 180, 1000, 640}, 16));
  CHECK(!f.active());
  const auto r = f.onFrame({280, 202, 1000, 618}, {280, 180, 1000, 640}, 20);
  CHECK(r && same(*r, 280, 202, 1000, 618));
  // A frame of another size while moving is a resize too, not a stale position.
  f.onHostBounds({290, 170, 1000, 640}, 40);
  const auto r2 = f.onFrame({290, 192, 1100, 618}, {290, 170, 1100, 640}, 44);
  CHECK(r2 && same(*r2, 290, 192, 1100, 618));
  CHECK(!f.active());
}

static void testNothingIsFollowedBeforeAFrameAndAfterAReset() {
  MoveFollower f;
  CHECK(!f.onHostBounds({316, 190, 960, 600}, 16));
  f.onFrame(kPanel, kHost, 0);
  f.reset();
  CHECK(!f.onHostBounds({316, 190, 960, 600}, 16));
  CHECK(!f.active());
}

int main() {
  testTheScreenWindowListIsFlippedToCocoaWithTheMainDisplaysHeight();
  testAFrameWhileTheHostStandsStillIsTakenAsItIs();
  testAMovingHostWindowPullsThePanelAlongWithItsOwnOffset();
  testAStalePluginFrameDuringAMoveDoesNotPullThePanelBack();
  testWhenTheHostStopsThePluginsLastFrameIsTheAuthority();
  testAFrameOlderThanTheLastMoveIsNeverTheAuthority();
  testTheOffsetSurvivesAMoveThatEndsWithoutAFrame();
  testAResizeIsLeftToThePluginsFrame();
  testNothingIsFollowedBeforeAFrameAndAfterAReset();
  testTheActivationGoesBackToWhoHadItAndNeverPullsTheUserBack();
  testAFrameLineRoundTripsAndNothingElseIsAFrame();
  testThePanelIsHiddenOnlyForReasonsOfTheHostWindow();
  testThePanelIsPutBackAboveTheHostWindowOnlyWhenItIsBelow();
  testAPanelIsCoveredOnlyWhenWindowsInFrontHideAllOfIt();
  testAPanelIsNotOrderedBeforeTheHostWindowIsOnTheScreenAndAStrandedPanelIsNeverCovered();
  testAHostWindowThatNeverShowsInTheListStillGetsItsPanelAndAPanelOffTheActiveSpaceGetsOnlyAReorder();
  testARecoveryIsInThreeStagesALateOneASecondApartAndThenNoMore();
  testNoStageIsDoneWhileKeysAreHeldADialogIsOpenOrTheDisplayIsAsleep();
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("panel protocol tests passed");
  return 0;
}
