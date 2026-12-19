#include "pattern.h"

#include <cmath>

#include "hash.h"
#include "modulation.h"
#include "sanitize.h"

namespace llmsynth {

namespace {
constexpr float kEps = 1e-4f;  // beats: below a control interval at any tempo
constexpr int kDroneVelocity = 100;

int velocityOf(float v01) {
  const int v = static_cast<int>(v01 * 127.0f + 0.5f);
  return v < 1 ? 1 : (v > 127 ? 127 : v);
}
}  // namespace

void PatternPlayer::init(NoteSink* sink) {
  sink_ = sink;
  pat_ = schema::Pattern{};
  pat_.stepCount = 1;
  heldCount_ = 0;
  latch_ = false;
  playing_ = false;
  running_ = false;
  droneMuted_ = false;
  droneCount_ = 0;
  soundingCount_ = 0;
  stepIndex_ = 0;
  lastStep_ = -1;
  arpPos_ = 0;
  grid_ = 0.0f;
  untilFire_ = 0.0f;
  beat_ = 0.0f;
  alignStart_ = false;
  seed_ = 1;
  seeded_ = false;
  startCount_ = 0;
  rng_ = 1;
  now_ = 0;
  traceCount_ = 0;
  tracing_ = false;
}

void PatternPlayer::seed(uint32_t s) {
  seed_ = s;
  seeded_ = true;
}

void PatternPlayer::traceEnable(bool on) {
  tracing_ = on;
  traceCount_ = 0;
}

void PatternPlayer::record(int note, int velocity, int gate) {
#if LLM_EVENT_TRACE
  if (!tracing_ || traceCount_ >= kTraceCapacity) return;
  trace_[traceCount_++] = {now_, static_cast<uint8_t>(note), static_cast<uint8_t>(velocity), static_cast<uint8_t>(gate)};
#else
  (void)note;
  (void)velocity;
  (void)gate;
#endif
}

float PatternPlayer::rand01() {
  uint32_t x = rng_;
  x ^= x << 13;
  x ^= x >> 17;
  x ^= x << 5;
  rng_ = x;
  return static_cast<float>(x >> 8) * (1.0f / 16777216.0f);
}

int PatternPlayer::heldIndex(int note) const {
  for (int i = 0; i < heldCount_; ++i)
    if (held_[i].note == note) return i;
  return -1;
}

void PatternPlayer::removeHeld(int index) {
  for (int i = index; i + 1 < heldCount_; ++i) held_[i] = held_[i + 1];
  --heldCount_;
}

bool PatternPlayer::anyDown() const {
  for (int i = 0; i < heldCount_; ++i)
    if (held_[i].down) return true;
  return false;
}

void PatternPlayer::clearUp() {
  for (int i = heldCount_ - 1; i >= 0; --i) {
    if (held_[i].down) continue;
    if (held_[i].direct) sink_->stopNote(held_[i].note);
    removeHeld(i);
  }
}

void PatternPlayer::maybeStopAfterKeys() {
  if (running_ && !playing_ && patternMode() && heldCount_ == 0) stopPattern();
}

void PatternPlayer::keyOn(int note, int velocity) {
  if (latch_ && heldCount_ > 0 && !anyDown()) clearUp();  // a fresh set
  const int i = heldIndex(note);
  if (i >= 0) {
    held_[i].velocity = velocity;
    held_[i].down = true;
    if (held_[i].direct) sink_->startNote(note, velocity);
  } else {
    if (heldCount_ >= kMaxHeldKeys) return;
    held_[heldCount_++] = {note, velocity, true, !patternMode()};
    if (!patternMode()) sink_->startNote(note, velocity);
  }
  if (patternMode() && !running_) startPattern();
}

void PatternPlayer::keyOff(int note) {
  const int i = heldIndex(note);
  if (i < 0) {
    if (!patternMode()) sink_->stopNote(note);
    return;
  }
  held_[i].down = false;
  if (!latch_) {
    if (held_[i].direct) sink_->stopNote(note);
    removeHeld(i);
  }
  maybeStopAfterKeys();
}

void PatternPlayer::setLatch(bool on) {
  if (latch_ == on) return;
  latch_ = on;
  if (!on) {
    clearUp();
    maybeStopAfterKeys();
  }
}

void PatternPlayer::allNotesOff() {
  heldCount_ = 0;
  soundingCount_ = 0;
  if (droneCount_ > 0) droneMuted_ = true;
  droneCount_ = 0;
  if (running_ && !playing_) running_ = false;
}

void PatternPlayer::play() {
  if (pat_.mode == 0) return;
  playing_ = true;
  droneMuted_ = false;
  if (patternMode() && !running_) startPattern();
  reconcileDrone();
}

void PatternPlayer::stop() {
  playing_ = false;
  droneMuted_ = false;
  if (running_) stopPattern();
  reconcileDrone();
}

void PatternPlayer::setPattern(const schema::Pattern& p) {
  const int oldMode = pat_.mode;
  pat_ = p;
  if (pat_.stepCount < 1) pat_.stepCount = 1;
  if (pat_.mode == 0) playing_ = false;
  if (running_ && !patternMode()) stopPattern();
  for (int i = 0; i < heldCount_; ++i) {
    const bool want = !patternMode();
    if (want && !held_[i].direct) {
      sink_->startNote(held_[i].note, held_[i].velocity);
      held_[i].direct = true;
    } else if (!want && held_[i].direct) {
      sink_->stopNote(held_[i].note);
      held_[i].direct = false;
    }
  }
  if (!running_ && patternMode() && oldMode != pat_.mode && (playing_ || heldCount_ > 0)) startPattern();
  reconcileDrone();
}

void PatternPlayer::startPattern() {
  running_ = true;
  stepIndex_ = 0;
  lastStep_ = -1;
  arpPos_ = 0;
  grid_ = 0.0f;
  if (alignStart_) {  // with the host's clock a start waits for the next point of the division grid
    const float length = divisionBeats(pat_.division);
    const float r = std::fmod(beat_, length);
    grid_ = (r < kEps || length - r < kEps) ? 0.0f : length - r;
  }
  untilFire_ = grid_;
  ++startCount_;
  uint32_t s = seeded_ ? seed_ : hash32(seed_ + now_ * 2654435761U + startCount_);
  rng_ = s ? s : 1U;
}

void PatternPlayer::stopPattern() {
  running_ = false;
  lastStep_ = -1;
  releaseSounding();
}

void PatternPlayer::releaseSounding() {
  for (int i = 0; i < soundingCount_; ++i) {
    sink_->stopNote(sounding_[i].note);
    record(sounding_[i].note, 0, 0);
  }
  soundingCount_ = 0;
}

int PatternPlayer::noteSet(NoteVel* out) const {
  if (heldCount_ > 0) {
    for (int i = 0; i < heldCount_; ++i) out[i] = {held_[i].note, static_cast<float>(held_[i].velocity) / 127.0f};
    return heldCount_;
  }
  if (!playing_) return 0;
  int n = 0;
  for (int i = 0; i < pat_.chordLength && i < schema::kChordCapacity; ++i) {
    const int note = pat_.root + pat_.chord[i];
    if (note >= 0 && note <= 127) out[n++] = {note, 1.0f};
  }
  return n;
}

int PatternPlayer::arpList(const NoteVel* set, int n, NoteVel* out) const {
  NoteVel base[kMaxHeldKeys];
  for (int i = 0; i < n; ++i) base[i] = set[i];
  const int order = pat_.order;  // 0 up, 1 down, 2 up-down, 3 as-played, 4 random
  if (order != 3) {
    for (int i = 1; i < n; ++i) {  // insertion sort, ascending
      const NoteVel v = base[i];
      int j = i - 1;
      while (j >= 0 && base[j].note > v.note) {
        base[j + 1] = base[j];
        --j;
      }
      base[j + 1] = v;
    }
  }
  NoteVel up[kMaxArp];
  int m = 0;
  for (int o = 0; o < pat_.octaves; ++o)
    for (int i = 0; i < n; ++i) {
      const int note = base[i].note + 12 * o;
      if (note <= 127 && m < kMaxArp) up[m++] = {note, base[i].velocity};
    }
  int count = 0;
  if (order == 1) {
    for (int i = m - 1; i >= 0; --i) out[count++] = up[i];
  } else {
    for (int i = 0; i < m; ++i) out[count++] = up[i];
    if (order == 2)
      for (int i = m - 2; i >= 1; --i) out[count++] = up[i];
  }
  return count;
}

void PatternPlayer::emit(int note, float velocity01, float gateBeats) {
  if (note < 0 || note > 127) return;
  for (int i = 0; i < soundingCount_; ++i) {
    if (sounding_[i].note != note) continue;
    sounding_[i].beatsLeft = gateBeats;  // a tie on the same pitch: the note goes on, with no new attack
    return;
  }
  if (soundingCount_ >= kMaxSounding) return;
  const int vel = velocityOf(velocity01);
  sink_->startNote(note, vel);
  record(note, vel, 1);
  sounding_[soundingCount_++] = {note, gateBeats};
}

void PatternPlayer::fireStep() {
  const int k = stepIndex_ % pat_.stepCount;
  const schema::PatternStep& s = pat_.steps[k];
  const float length = divisionBeats(pat_.division);
  lastStep_ = k;
  const float r = rand01();  // one draw per step, whatever it does, so a trace depends only on the seed
  if (s.velocity > 0.0f && r * 100.0f < s.probability) {
    NoteVel set[kMaxHeldKeys];
    const int n = noteSet(set);
    const float gate = s.gate * 0.01f * length;
    const float vel = s.velocity * 0.01f;
    if (n > 0 && pat_.mode == 1) {
      NoteVel list[kMaxArpOut];
      const int m = arpList(set, n, list);
      if (m > 0) {
        int index = arpPos_ % m;
        if (pat_.order == 4) {
          index = static_cast<int>(rand01() * static_cast<float>(m));
          if (index >= m) index = m - 1;
        }
        arpPos_ = index + 1;
        if (pat_.order == 4) arpPos_ = 0;
        emit(list[index].note + s.offset, list[index].velocity * vel, gate);
      }
    } else if (n > 0) {
      for (int i = 0; i < n; ++i) emit(set[i].note + s.offset, set[i].velocity * vel, gate);
    }
  }
  ++stepIndex_;
  grid_ += length;
  untilFire_ = grid_ + ((stepIndex_ & 1) ? pat_.swing * 0.01f * length / 3.0f : 0.0f);
}

void PatternPlayer::reconcileDrone() {
  int want[schema::kChordCapacity];
  int wantCount = 0;
  if (playing_ && pat_.mode == 3 && !droneMuted_) {
    for (int i = 0; i < pat_.chordLength && i < schema::kChordCapacity; ++i) {
      const int note = pat_.root + pat_.chord[i];
      if (note >= 0 && note <= 127) want[wantCount++] = note;
    }
  }
  int keep[schema::kChordCapacity];
  int keepCount = 0;
  for (int i = 0; i < droneCount_; ++i) {
    bool wanted = false;
    for (int j = 0; j < wantCount; ++j) wanted |= want[j] == droneNotes_[i];
    if (wanted) {
      keep[keepCount++] = droneNotes_[i];
    } else {
      sink_->stopNote(droneNotes_[i]);
      record(droneNotes_[i], 0, 0);
    }
  }
  for (int j = 0; j < wantCount; ++j) {
    bool present = false;
    for (int i = 0; i < keepCount; ++i) present |= keep[i] == want[j];
    if (present) continue;
    sink_->startNote(want[j], kDroneVelocity);
    record(want[j], kDroneVelocity, 1);
    keep[keepCount++] = want[j];
  }
  for (int i = 0; i < keepCount; ++i) droneNotes_[i] = keep[i];
  droneCount_ = keepCount;
}

bool PatternPlayer::advance(uint32_t sample) {
  now_ = sample;
  reconcileDrone();
  for (int i = 0; i < soundingCount_;) {
    if (sounding_[i].beatsLeft > kEps) {
      ++i;
      continue;
    }
    sink_->stopNote(sounding_[i].note);
    record(sounding_[i].note, 0, 0);
    for (int j = i; j + 1 < soundingCount_; ++j) sounding_[j] = sounding_[j + 1];
    --soundingCount_;
  }
  if (running_ && untilFire_ <= kEps) {
    fireStep();
    return true;
  }
  return false;
}

void PatternPlayer::elapse(float beats) {
  grid_ -= beats;
  untilFire_ -= beats;
  for (int i = 0; i < soundingCount_; ++i) sounding_[i].beatsLeft -= beats;
}

}  // namespace llmsynth
