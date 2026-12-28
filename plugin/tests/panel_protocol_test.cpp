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
  CHECK(std::string(recoveryBlockedBy(false, false, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(true, false, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, true, false, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, false, true, false)).empty());
  CHECK(!std::string(recoveryBlockedBy(false, false, false, true)).empty());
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

int main() {
  testTheActivationGoesBackToWhoHadItAndNeverPullsTheUserBack();
  testAFrameLineRoundTripsAndNothingElseIsAFrame();
  testThePanelIsHiddenOnlyForReasonsOfTheHostWindow();
  testThePanelIsPutBackAboveTheHostWindowOnlyWhenItIsBelow();
  testAPanelIsCoveredOnlyWhenWindowsInFrontHideAllOfIt();
  testARecoveryIsInThreeStagesALateOneASecondApartAndThenNoMore();
  testNoStageIsDoneWhileKeysAreHeldADialogIsOpenOrTheDisplayIsAsleep();
  if (g_failures) {
    std::fprintf(stderr, "%d check(s) failed\n", g_failures);
    return 1;
  }
  std::puts("panel protocol tests passed");
  return 0;
}
