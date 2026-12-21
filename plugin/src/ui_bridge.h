// What passes between the Plugin's window and its instance (docs/plugin-window.md): the instance owns the state (ADR 0005), the
// window is a view. One JSON object per line each way, independent of how the lines travel (the helper process's pipes) so that
// tests drive it without a window.
//
// Threads. `fromUi` and `poll` run on the main thread (the GUI timer). What the player does that the audio thread must carry out
// (notes, bend, wheel, Pattern, Latch, parameter values) goes through a lock-free queue that `drain` empties on the audio thread
// (the process call, or the host's parameter flush when it is not processing); nothing there allocates or waits.
#pragma once
#include <atomic>
#include <condition_variable>
#include <cstdint>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <string>
#include <string_view>
#include <vector>

#include "choc/containers/choc_Value.h"
#include "instrument.h"
#include "key_vault.h"
#include "library_folder.h"
#include "settings_file.h"

namespace otomancer {

class UiBridge {
 public:
  struct Hooks {
    std::function<void()> requestFlush;                          // a parameter moved: the host should call params.flush if it is not processing
    std::function<void(const std::string (&names)[4])> macroNames;  // the Patch's Macro names changed
    std::function<void()> markDirty;                             // the project holds something new
  };
  UiBridge(Instrument& instrument, Hooks hooks);
  ~UiBridge();

  // Main thread. One line from the window. A line that is not understood changes nothing.
  void fromUi(std::string_view line);
  // Main thread. The lines the window is owed: the instance's changes since the last call that the window did not make itself
  // (a Patch from the Plugin host's browser or project, a Macro or Morph position from automation or a CC), and the engine's status.
  std::vector<std::string> poll();

  // Main thread. The window is gone: what it held (notes, Latch, a gesture) is released.
  void closed();
  // Audio thread. Applies the queued commands. `moved(context, id, value)` is called for each host parameter the window moved,
  // so that the Plugin can tell its host.
  // `released` is called when the player let go of a control, so that the gestures the moves opened can end.
  using ParamMoved = void (*)(void* context, uint32_t id, double value);
  using Released = void (*)(void* context);
  void drain(ParamMoved moved, Released released, void* context);

 private:
  struct Command {
    enum Kind : uint8_t { NoteOn, NoteOff, AllNotesOff, PitchBend, ModWheel, Param, GestureEnd, Transport, Latch, EngineParam, Capture } kind;
    int a;
    double value;
  };
  static constexpr uint32_t kQueueSize = 1024;  // a power of two
  bool push(const Command& c);  // false when the queue is full
  void release();
  void libraryRequest(const choc::value::ValueView& request);
  void libraryReply(int id, bool ok);
  void settingsRequest(const choc::value::ValueView& request);
  void keysRequest(const choc::value::ValueView& request);
  void newKeysEpoch();  // the window changed: answers owed to the last one are dropped
  void addMorph(choc::value::Value& message) const;  // the Morph the instance holds: {engaged, json}

  Instrument& instrument_;
  Hooks hooks_;
  Command queue_[kQueueSize];
  std::atomic<uint32_t> head_{0}, tail_{0};  // head_: written by the main thread; tail_: by the audio thread

  // Main thread only: what the window already has.
  bool helloSeen_ = false;
  std::vector<std::string> outbox_;
  // The Library on disk (docs/library.md, Storage): opened by the window's first request, dropped when the window goes. Its answers
  // wait here and go out a few at a time, so that a large Library never makes one huge line.
  std::unique_ptr<LibraryFolder> library_;
  std::deque<std::string> libraryOut_;
  // The settings file, shared by every instance (docs/plugin-midi.md): this instance's instrument is attached to it from the start, so
  // the MIDI learn bindings apply with no window; the window reads and writes the text, and is told when another instance changes it.
  std::shared_ptr<SettingsFile> settings_;
  uint32_t seenSettings_ = 0;
  // The window's undo stack, kept as the opaque text it handed over (ADR 0005): it outlives the window, is never read here and is
  // never part of the project's state. A new instance, which is what a reopened project is, starts with none.
  std::string undo_;
  // What the window said it was generating, as the opaque text it handed over, until it says it is done. A window that goes away in the
  // middle of a Generation cancels it (its calls die with it), and the next window is told once, in `state`, that it was interrupted.
  // Kept in memory only: never part of the project.
  std::string running_;
  // The provider keys (docs/privacy.md, Plugin). The keychain can block (a locked keyring asks for a password), so its calls run on a
  // worker thread of their own and the answers are collected by `poll`. Answers for a window that has gone are dropped.
  struct KeyJobs;
  std::shared_ptr<KeyJobs> keyJobs_;
  uint32_t seenRevision_ = 0;
  double seenParam_[5] = {};  // the instance's values as of the last poll (Macros 1-4, Morph position)
  double uiParam_[5] = {};    // the last value the window itself sent
  uint32_t pushedAt_[5] = {};  // head_ after the window's last move of that parameter: until tail_ passes it, the move is on its way
  bool held_[128] = {};        // notes the window holds down
  bool latched_ = false, moving_ = false;
  struct Status {
    int voices = -1;
    double peak = -1.0;
    bool running = false, playing = false;
    int step = -2;
  } seenStatus_;
};

}  // namespace otomancer
