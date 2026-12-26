// Up to four controllers the page writes (web/src/input.ts: gamepads, the keyboard as pad 0) into a
// block in shared memory, read here as ReXGlue input devices.
//
// The block (WebInput, registered through web.input_register): a sequence word the page makes odd
// while it writes and even when done, then four WebPad entries, then whether the page is hidden.
//
// FIFA_PRESS="12:A,15.5:START" presses buttons at those seconds, for tests without a page.
#include "web_input.h"

#include <array>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <vector>

#include <rex/ui/virtual_key.h>

__attribute__((import_module("web"), import_name("input_register"))) extern "C" void web_input_register(uint32_t block);

namespace web {
namespace {
using namespace rex;
using namespace rex::input;
using Clock = std::chrono::steady_clock;

struct WebPad {
  uint32_t connected;
  uint16_t buttons;  // XINPUT_GAMEPAD_* bits
  uint8_t left_trigger, right_trigger;
  int16_t lx, ly, rx, ry;
  uint16_t vibration_left, vibration_right;  // written by the game, read by the page
};
static_assert(sizeof(WebPad) == 20);

struct WebInput {
  uint32_t magic;  // 'WINP'
  uint32_t sequence;
  WebPad pads[4];
  uint32_t hidden;
};
WebInput g_block{0x504E4957u, 0, {}, 0};

struct Press { double at; uint16_t button; };

constexpr uint64_t kFirstId = 0x57454230;  // 'WEB0'
constexpr double kHold = 0.15;

constexpr std::pair<const char*, uint16_t> kNames[] = {
    {"UP", 0x1}, {"DOWN", 0x2}, {"LEFT", 0x4}, {"RIGHT", 0x8}, {"START", 0x10}, {"BACK", 0x20},
    {"LB", 0x100}, {"RB", 0x200}, {"A", 0x1000}, {"B", 0x2000}, {"X", 0x4000}, {"Y", 0x8000}};

using VK = rex::ui::VirtualKey;
constexpr std::array<VK, 26> kKeys = {
    VK::kXInputPadDpadUp, VK::kXInputPadDpadDown, VK::kXInputPadDpadLeft, VK::kXInputPadDpadRight,
    VK::kXInputPadStart, VK::kXInputPadBack, VK::kXInputPadLThumbPress, VK::kXInputPadRThumbPress,
    VK::kXInputPadLShoulder, VK::kXInputPadRShoulder, VK::kNone, VK::kNone,
    VK::kXInputPadA, VK::kXInputPadB, VK::kXInputPadX, VK::kXInputPadY,
    VK::kXInputPadLTrigger, VK::kXInputPadRTrigger,
    VK::kXInputPadLThumbUp, VK::kXInputPadLThumbDown, VK::kXInputPadLThumbRight, VK::kXInputPadLThumbLeft,
    VK::kXInputPadRThumbUp, VK::kXInputPadRThumbDown, VK::kXInputPadRThumbRight, VK::kXInputPadRThumbLeft};

uint32_t KeyBits(const WebPad& p) {
  constexpr int kStick = 16384;
  uint32_t k = p.buttons;
  auto add = [&](int bit, bool on) { if (on) k |= 1u << bit; };
  add(16, p.left_trigger > 30); add(17, p.right_trigger > 30);
  add(18, p.ly > kStick); add(19, p.ly < -kStick); add(20, p.lx > kStick); add(21, p.lx < -kStick);
  add(22, p.ry > kStick); add(23, p.ry < -kStick); add(24, p.rx > kStick); add(25, p.rx < -kStick);
  return k;
}

class WebInputDriver final : public InputDriver {
 public:
  WebInputDriver() : InputDriver(nullptr, 0) {}

  X_STATUS Setup() override {
    if (const char* s = std::getenv("FIFA_PRESS")) {
      std::string text = s;
      for (size_t at = 0; at < text.size();) {
        const size_t end = std::min(text.find(',', at), text.size());
        const std::string item = text.substr(at, end - at);
        if (const size_t colon = item.find(':'); colon != std::string::npos)
          for (auto [name, bit] : kNames)
            if (item.substr(colon + 1) == name) presses_.push_back({std::atof(item.c_str()), bit});
        at = end + 1;
      }
      std::fprintf(stderr, "[input] %zu scripted presses\n", presses_.size());
    }
    web_input_register(uint32_t(reinterpret_cast<uintptr_t>(&g_block)));
    return X_STATUS_SUCCESS;
  }

  void EnumerateDevices(std::vector<DeviceInfo>& out) override {
    std::lock_guard lock(mutex_);
    for (uint32_t i = 0; i < 4; i++) {
      // Pad 0 is always there: the keyboard drives it.
      if (i && !Read(i).connected) continue;
      DeviceInfo info;
      info.id = DeviceId(kFirstId + i);
      info.name = "Browser controller " + std::to_string(i + 1);
      out.push_back(info);
    }
  }

  X_RESULT GetDeviceState(DeviceId id, X_INPUT_STATE* out) override {
    const int i = Index(id);
    if (i < 0) return X_ERROR_DEVICE_NOT_CONNECTED;
    std::lock_guard lock(mutex_);
    const WebPad p = Read(i);
    if (std::memcmp(&p, &last_[i], offsetof(WebPad, vibration_left))) { last_[i] = p; packet_[i]++; }
    if (out) {
      out->packet_number = packet_[i];
      out->gamepad.buttons = p.buttons;
      out->gamepad.left_trigger = p.left_trigger;
      out->gamepad.right_trigger = p.right_trigger;
      out->gamepad.thumb_lx = p.lx; out->gamepad.thumb_ly = p.ly;
      out->gamepad.thumb_rx = p.rx; out->gamepad.thumb_ry = p.ry;
    }
    return X_ERROR_SUCCESS;
  }

  X_RESULT GetDeviceCapabilities(DeviceId id, uint32_t, X_INPUT_CAPABILITIES* out) override {
    if (Index(id) < 0) return X_ERROR_DEVICE_NOT_CONNECTED;
    if (out) {
      std::memset(out, 0, sizeof(*out));
      out->type = XINPUT_DEVTYPE_GAMEPAD;
      out->sub_type = 1;
      out->flags = X_INPUT_CAPS_FFB_SUPPORTED;
      out->gamepad.buttons = 0xF3FF;
      out->gamepad.left_trigger = out->gamepad.right_trigger = 0xFF;
      out->gamepad.thumb_lx = out->gamepad.thumb_ly = int16_t(0x7FFF);
      out->gamepad.thumb_rx = out->gamepad.thumb_ry = int16_t(0x7FFF);
      out->vibration.left_motor_speed = out->vibration.right_motor_speed = 0xFFFF;
    }
    return X_ERROR_SUCCESS;
  }

  X_RESULT SetDeviceVibration(DeviceId id, X_INPUT_VIBRATION* v) override {
    const int i = Index(id);
    if (i < 0) return X_ERROR_DEVICE_NOT_CONNECTED;
    __atomic_store_n(&g_block.pads[i].vibration_left, uint16_t(v->left_motor_speed), __ATOMIC_RELAXED);
    __atomic_store_n(&g_block.pads[i].vibration_right, uint16_t(v->right_motor_speed), __ATOMIC_RELAXED);
    return X_ERROR_SUCCESS;
  }

  X_RESULT GetDeviceKeystroke(DeviceId id, uint32_t, X_INPUT_KEYSTROKE* out) override {
    const int i = Index(id);
    if (i < 0) return X_ERROR_DEVICE_NOT_CONNECTED;
    if (!out) return X_ERROR_BAD_ARGUMENTS;
    std::lock_guard lock(mutex_);
    const uint32_t now = KeyBits(Read(i)), changed = now ^ keys_[i];
    const auto time = Clock::now();
    auto fill = [&](int bit, uint16_t flags) {
      std::memset(out, 0, sizeof(*out));
      out->virtual_key = uint16_t(kKeys[bit]);
      out->flags = flags;
      return X_ERROR_SUCCESS;
    };
    for (int bit = 0; bit < int(kKeys.size()); bit++) {
      if (!(changed >> bit & 1)) continue;
      keys_[i] ^= 1u << bit;
      if (kKeys[bit] == VK::kNone) continue;
      const bool down = now >> bit & 1;
      repeat_bit_[i] = down ? bit : -1;
      repeat_at_[i] = time + std::chrono::milliseconds(400);
      return fill(bit, down ? X_INPUT_KEYSTROKE_KEYDOWN : X_INPUT_KEYSTROKE_KEYUP);
    }
    if (repeat_bit_[i] >= 0 && time >= repeat_at_[i]) {
      repeat_at_[i] = time + std::chrono::milliseconds(100);
      return fill(repeat_bit_[i], X_INPUT_KEYSTROKE_KEYDOWN | X_INPUT_KEYSTROKE_REPEAT);
    }
    return X_ERROR_EMPTY;
  }

 private:
  static int Index(DeviceId id) {
    const uint64_t i = uint64_t(id) - kFirstId;
    return i < 4 ? int(i) : -1;
  }

  // A consistent copy, or the previous one while the page is in the middle of writing.
  WebPad Read(uint32_t i) {
    for (int attempt = 0; attempt < 64; attempt++) {
      const uint32_t before = __atomic_load_n(&g_block.sequence, __ATOMIC_ACQUIRE);
      if (before & 1) continue;
      WebPad p;
      std::memcpy(&p, &g_block.pads[i], sizeof(p));
      if (__atomic_load_n(&g_block.sequence, __ATOMIC_ACQUIRE) != before) continue;
      copy_[i] = p;
      break;
    }
    WebPad p = copy_[i];
    if (i == 0 && !presses_.empty()) {
      const double t = std::chrono::duration<double>(Clock::now() - start_).count();
      for (const Press& press : presses_)
        if (t >= press.at && t < press.at + kHold) p.buttons |= press.button;
    }
    return p;
  }

  std::mutex mutex_;
  std::vector<Press> presses_;
  const Clock::time_point start_ = Clock::now();
  WebPad copy_[4]{}, last_[4]{};
  uint32_t packet_[4]{}, keys_[4]{};
  int repeat_bit_[4]{-1, -1, -1, -1};
  Clock::time_point repeat_at_[4]{};
};
}  // namespace

std::unique_ptr<rex::input::InputDriver> CreateInputDriver() { return std::make_unique<WebInputDriver>(); }
}  // namespace web
