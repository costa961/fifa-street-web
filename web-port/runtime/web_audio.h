// Sound output for the browser build (web_audio.cpp).
#pragma once
#include <memory>
#include <rex/audio/audio_system.h>

namespace web {
class WebAudioSystem : public rex::audio::AudioSystem {
 public:
  explicit WebAudioSystem(rex::runtime::FunctionDispatcher* dispatcher) : AudioSystem(dispatcher) {}
  static bool IsAvailable() { return true; }
  static std::unique_ptr<rex::audio::AudioSystem> Create(rex::runtime::FunctionDispatcher* dispatcher) {
    return std::make_unique<WebAudioSystem>(dispatcher);
  }
  rex::X_STATUS CreateDriver(size_t index, rex::thread::Semaphore* semaphore, rex::audio::AudioDriver** out) override;
  void DestroyDriver(rex::audio::AudioDriver* driver) override;
};
}  // namespace web
