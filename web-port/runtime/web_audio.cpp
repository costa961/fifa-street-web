// The game's 5.1 frames, folded to stereo and mixed, go into a ring in shared memory that the page's
// AudioWorklet (web/src/audio-worklet.ts) plays. A pump thread moves the frames the game has ready into
// the ring, and asks the game for as many more (its semaphore), one at a time. Without a page the ring empties at the
// real rate, so the game's clock is the same.
//
// The ring (WebAudio, registered through web.audio_register): fixed fields, then the frames. The
// pump advances `write`, the worklet `read` (frame counters modulo 2^32, capacity a power of two).
#include "web_audio.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <mutex>
#include <thread>
#include <vector>

#include <rex/audio/audio_driver.h>
#include <rex/audio/conversion.h>
#include <rex/audio/downmix.h>
#include <rex/logging.h>

__attribute__((import_module("web"), import_name("audio_register"))) extern "C" void web_audio_register(uint32_t ring);

namespace web {
namespace {
using rex::audio::AudioDriver;
constexpr uint32_t kCapacity = 1u << 13;  // frames: 170 ms
constexpr uint32_t kRate = 48000, kFrame = 256;

struct WebAudio {
  uint32_t magic;  // 'WAUD'
  uint32_t sample_rate, channels, capacity;
  uint32_t samples;   // address of the ring's floats
  uint32_t attached;  // the page's worklet plays the ring
  uint32_t write, read;
  uint32_t underruns;
  uint32_t reserved[7];
};
float g_samples[kCapacity * 2];
WebAudio g_ring{0x44554157u, kRate, 2, kCapacity, 0, 0, 0, 0, 0, {}};

// FIFA_AUDIO_STATS=1: per second, how the game answers.
struct Stats {
  uint32_t asked = 0, given = 0, late = 0;
  double answer_ms = 0, worst_ms = 0;
  std::chrono::steady_clock::time_point asked_at, since;
} g_stats;
const bool g_log_stats = std::getenv("FIFA_AUDIO_STATS") != nullptr;

class Driver;
std::mutex g_mutex;
std::vector<Driver*> g_drivers;
std::chrono::steady_clock::time_point g_late_at;  // the last frame refused (SubmitFrame), under g_mutex; zero: asked again

class Driver final : public AudioDriver {
 public:
  Driver(rex::memory::Memory* memory, rex::thread::Semaphore* semaphore) : AudioDriver(memory), semaphore_(semaphore) {}
  void SubmitFrame(uint32_t address) override {
    std::vector<float> frame(kFrame * 6);
    std::memcpy(frame.data(), memory_->TranslateVirtual<float*>(address), frame.size() * sizeof(float));
    const bool silent = std::all_of(frame.begin(), frame.end(), [](float v) { return v == 0.0f; });
    std::lock_guard lock(g_mutex);
    if (g_log_stats) {
      const auto now = std::chrono::steady_clock::now();
      const double ms = std::chrono::duration<double, std::milli>(now - g_stats.asked_at).count();
      g_stats.answer_ms += ms;
      g_stats.worst_ms = std::max(g_stats.worst_ms, ms);
      (silent ? g_stats.late : g_stats.given)++;
      if (now - g_stats.since > std::chrono::seconds(1)) {
        std::fprintf(stderr, "[audio] asked %u, given %u, silent %u; answer %.2f ms, worst %.1f; owed %u, queued %zu\n", g_stats.asked, g_stats.given,
                     g_stats.late, g_stats.answer_ms / (g_stats.given + g_stats.late), g_stats.worst_ms, owed_, queue_.size());
        g_stats = {};
        g_stats.since = now;
      }
    }
    // Silence in the middle of sound: the game's mixer was late, and its callback had nothing to give.
    // Asked again a moment later it gives the frame it missed, and the frames waiting here cover the
    // delay. When the silence goes on, it is meant.
    if (silent && late_ < kMostLate) {
      late_++;
      owed_++;
      g_late_at = std::chrono::steady_clock::now();
      return;
    }
    if (!silent) late_ = 0;
    queue_.push_back(std::move(frame));
  }
  // Under g_mutex: adds this client's next frame to the mix. The game then owes one (Ask).
  bool Mix(float* mix) {
    if (queue_.empty()) return false;
    float stereo[kFrame * 2];
    rex::audio::conversion::sequential_6_BE_to_interleaved_2_LE(stereo, queue_.front().data(), kFrame,
                                                                rex::audio::GetStereoFold(), rex::audio::GetOutputGain());
    for (uint32_t i = 0; i < kFrame * 2; i++) mix[i] += stereo[i];
    queue_.pop_front();
    owed_++;
    return true;
  }
  // Under g_mutex: asks the game for one of the frames it owes.
  bool Ask() {
    if (!owed_) return false;
    owed_--;
    if (g_log_stats) {
      g_stats.asked++;
      g_stats.asked_at = std::chrono::steady_clock::now();
    }
    semaphore_->Release(1, nullptr);
    return true;
  }
  bool owes() const { return owed_ != 0; }

 private:
  rex::thread::Semaphore* semaphore_;
  std::deque<std::vector<float>> queue_;
  uint32_t owed_ = 0;
  static constexpr uint32_t kMostLate = 40;
  uint32_t late_ = kMostLate;  // silent frames refused since the last with sound
};

void Pump() {
  const char* s = std::getenv("FIFA_AUDIO_LATENCY_MS");
  const uint32_t ahead = std::clamp<uint32_t>((s ? std::atoi(s) : 64) * kRate / 1000, kFrame, kCapacity - kFrame);
  auto clock = std::chrono::steady_clock::now();
  // The game is asked for one frame at a time, spaced as the console's hardware asks for them (5.33 ms;
  // a little faster to catch up). Asked for several at once, its mixer thread has only the first ready
  // and its callback hands in silence for the others: gaps in the sound. What it has already handed in
  // goes to the ring at once, so a late wake-up here costs nothing while there is some of it.
  constexpr auto kPeriod = std::chrono::nanoseconds(1000000000ull * kFrame / kRate);
  constexpr auto kRetry = std::chrono::nanoseconds(300000);
  auto due = clock;
  for (;;) {
    const auto now = std::chrono::steady_clock::now();
    const bool attached = __atomic_load_n(&g_ring.attached, __ATOMIC_ACQUIRE);
    if (!attached) {
      const uint32_t played = uint32_t(std::chrono::duration<double>(now - clock).count() * kRate);
      __atomic_store_n(&g_ring.read, g_ring.read + std::min(played, g_ring.write - g_ring.read), __ATOMIC_RELEASE);
      clock += std::chrono::microseconds(uint64_t(played) * 1000000 / kRate);
    }
    const uint32_t read = __atomic_load_n(&g_ring.read, __ATOMIC_ACQUIRE);
    bool owed = false;
    {
      std::lock_guard lock(g_mutex);
      while (g_ring.write - read < ahead) {
        float mix[kFrame * 2] = {};
        bool any = false;
        for (Driver* d : g_drivers) any |= d->Mix(mix);
        if (!any) break;
        for (float& v : mix) v = std::clamp(v, -1.0f, 1.0f);
        std::memcpy(&g_samples[(g_ring.write & (kCapacity - 1)) * 2], mix, sizeof(mix));
        __atomic_store_n(&g_ring.write, g_ring.write + kFrame, __ATOMIC_RELEASE);
      }
      // The mixer does nothing until it is asked: soon again after a frame that was not ready.
      if (g_late_at.time_since_epoch().count()) {
        due = std::min(due, g_late_at + kRetry);
        if (now >= due) g_late_at = {};
      }
      if (now >= due) {
        bool asked = false;
        for (Driver* d : g_drivers) asked |= d->Ask();
        if (asked) due = std::max(due + (g_ring.write - read + kFrame * 2 < ahead ? kPeriod * 3 / 5 : kPeriod * 9 / 10), now - kPeriod);
      }
      for (Driver* d : g_drivers) owed |= d->owes();
    }
    if (owed) {
      // sleep_for, not a wait with a timeout: the page's clock makes it exact (web/src/host/clock.ts)
      const auto left = due - std::chrono::steady_clock::now();
      if (left > std::chrono::nanoseconds(0)) std::this_thread::sleep_for(std::min<std::chrono::nanoseconds>(left, kPeriod / 5));
    } else if (attached) {
      // until the worklet takes samples (it notifies)
      __builtin_wasm_memory_atomic_wait32(reinterpret_cast<int32_t*>(&g_ring.read), int32_t(read), 2'000'000);
    } else {
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
  }
}
}  // namespace

rex::X_STATUS WebAudioSystem::CreateDriver(size_t, rex::thread::Semaphore* semaphore, AudioDriver** out) {
  static std::once_flag once;
  std::call_once(once, [] {
    g_ring.samples = uint32_t(reinterpret_cast<uintptr_t>(g_samples));
    web_audio_register(uint32_t(reinterpret_cast<uintptr_t>(&g_ring)));
    std::thread(Pump).detach();
  });
  auto* driver = new Driver(memory_, semaphore);
  std::lock_guard lock(g_mutex);
  g_drivers.push_back(driver);
  *out = driver;
  return rex::X_STATUS(0);
}

void WebAudioSystem::DestroyDriver(AudioDriver* driver) {
  {
    std::lock_guard lock(g_mutex);
    std::erase(g_drivers, static_cast<Driver*>(driver));
  }
  delete driver;
}
}  // namespace web
