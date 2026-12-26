// The game's 5.1 frames, folded to stereo and mixed, go into a ring in shared memory that the page's
// AudioWorklet (web/src/audio-worklet.ts) plays. A pump thread keeps the ring a few frames ahead and
// asks the game for more (its semaphore) as they are used. Without a page the ring empties at the
// real rate, so the game's clock is the same.
//
// The ring (WebAudio, registered through web.audio_register): fixed fields, then the frames. The
// pump advances `write`, the worklet `read` (frame counters modulo 2^32, capacity a power of two).
#include "web_audio.h"

#include <algorithm>
#include <chrono>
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

class Driver;
std::mutex g_mutex;
std::vector<Driver*> g_drivers;

class Driver final : public AudioDriver {
 public:
  Driver(rex::memory::Memory* memory, rex::thread::Semaphore* semaphore) : AudioDriver(memory), semaphore_(semaphore) {}
  void SubmitFrame(uint32_t address) override {
    std::vector<float> frame(kFrame * 6);
    std::memcpy(frame.data(), memory_->TranslateVirtual<float*>(address), frame.size() * sizeof(float));
    std::lock_guard lock(g_mutex);
    queue_.push_back(std::move(frame));
  }
  // Under g_mutex: adds this client's next frame to the mix.
  bool Mix(float* mix) {
    if (queue_.empty()) return false;
    float stereo[kFrame * 2];
    rex::audio::conversion::sequential_6_BE_to_interleaved_2_LE(stereo, queue_.front().data(), kFrame,
                                                                rex::audio::GetStereoFold(), rex::audio::GetOutputGain());
    for (uint32_t i = 0; i < kFrame * 2; i++) mix[i] += stereo[i];
    queue_.pop_front();
    semaphore_->Release(1, nullptr);
    return true;
  }

 private:
  rex::thread::Semaphore* semaphore_;
  std::deque<std::vector<float>> queue_;
};

void Pump() {
  const char* s = std::getenv("FIFA_AUDIO_LATENCY_MS");
  const uint32_t ahead = std::clamp<uint32_t>((s ? std::atoi(s) : 64) * kRate / 1000, kFrame, kCapacity - kFrame);
  auto clock = std::chrono::steady_clock::now();
  // One frame at a time, spaced as the console's hardware asks for them (5.33 ms; a little faster
  // while the ring is low). Asked for several at once, the game's mixer thread has only the first
  // ready and its callback hands in silence for the others: gaps in the sound.
  auto due = clock;
  constexpr auto kPeriod = std::chrono::nanoseconds(1000000000ull * kFrame / kRate);
  for (;;) {
    const auto now = std::chrono::steady_clock::now();
    if (!__atomic_load_n(&g_ring.attached, __ATOMIC_ACQUIRE)) {
      const uint32_t played = uint32_t(std::chrono::duration<double>(now - clock).count() * kRate);
      __atomic_store_n(&g_ring.read, g_ring.read + std::min(played, g_ring.write - g_ring.read), __ATOMIC_RELEASE);
      clock += std::chrono::microseconds(uint64_t(played) * 1000000 / kRate);
    }
    const uint32_t level = g_ring.write - __atomic_load_n(&g_ring.read, __ATOMIC_ACQUIRE);
    if (level < ahead && now >= due) {
      float mix[kFrame * 2] = {};
      bool any = false;
      {
        std::lock_guard lock(g_mutex);
        for (Driver* d : g_drivers) any |= d->Mix(mix);
      }
      if (any) {
        for (float& v : mix) v = std::clamp(v, -1.0f, 1.0f);
        std::memcpy(&g_samples[(g_ring.write & (kCapacity - 1)) * 2], mix, sizeof(mix));
        __atomic_store_n(&g_ring.write, g_ring.write + kFrame, __ATOMIC_RELEASE);
        due = std::max(due + (level + kFrame * 2 < ahead ? kPeriod * 3 / 4 : kPeriod), now - kPeriod);
      }
    }
    // Until the worklet takes samples (it notifies), rather than a sleep: Windows' timers can make
    // one of 1 ms last 15.
    const uint32_t read = __atomic_load_n(&g_ring.read, __ATOMIC_ACQUIRE);
    if (__atomic_load_n(&g_ring.attached, __ATOMIC_ACQUIRE))
      __builtin_wasm_memory_atomic_wait32(reinterpret_cast<int32_t*>(&g_ring.read), int32_t(read), 1'000'000);
    else
      std::this_thread::sleep_for(std::chrono::milliseconds(1));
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
