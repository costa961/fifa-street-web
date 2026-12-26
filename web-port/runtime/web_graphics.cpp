// ReXGlue's graphics system for the browser: connects the kernel (IGraphicsSystem) to the renderer
// in web-port/renderer (crashott-pc's Xenos renderer on the WebGPU recorder), in place of
// crashott-pc's gpu.cpp. As in ReXGlue's desktop GraphicsSystem, the command processor and the
// vblank are kernel host threads that run the title's interrupt callback themselves.
#include "web_graphics.h"

#include <atomic>
#include <chrono>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <mutex>
#include <condition_variable>
#include <thread>

#include <rex/logging.h>
#include <rex/system/function_dispatcher.h>
#include <rex/system/kernel_state.h>
#include <rex/system/mmio_handler.h>
#include <rex/system/xmemory.h>
#include <rex/system/xthread.h>
#include <rex/thread.h>

#include "diagnostics.h"
#include "gpu/gpu.h"
#include "gpu/renderer.h"
#include "kernel/memory.h"

extern uint32_t* g_pageVblanks;  // renderer/web/gpu_web/rhi_webgpu.cpp

Memory g_memory;  // guest address == linear address: base stays null

namespace {
using rex::X_STATUS;
using rex::system::XHostThread;
using rex::system::XThread;

constexpr uint32_t kHostRegisters = 0x1000 / 4;  // the page with CP_RB_WPTR, kept off guest memory
std::atomic<uint32_t> g_registers[kHostRegisters];

rex::runtime::FunctionDispatcher* g_dispatcher;
std::atomic<uint32_t> g_callback, g_callback_data;
std::atomic<uint64_t> g_vblanks, g_interrupts, g_vd_swaps, g_executed_swaps;
std::atomic<uint32_t> g_frame_limit{0};

// Late frames. With the vblank at a fixed 60 Hz, a frame that takes 18 ms instead of 16 waits for the next
// one and lasts 33: the picture jerks between 60 and 30 fps. So when the swap has been due for a whole
// period since the last one, its vblank comes at once, in place of the next regular one (their number per second,
// which the game may count, stays the same), and the regular ones take over again when they are in step.
constexpr int64_t kPeriodNs = 1'000'000'000 / 60;
std::atomic<int64_t> g_last_swap_ns;     // the swap's wait ended, or a late vblank was given
std::atomic<bool> g_swap_waits, g_vblank_advanced;
int64_t NowNs() { return std::chrono::steady_clock::now().time_since_epoch().count(); }

void Interrupt(uint32_t source, uint32_t cpu) {
  const uint32_t callback = g_callback;
  if (!callback) return;
  auto* thread = XThread::GetCurrentThread();
  thread->SetActiveCpu(uint8_t(cpu));
  uint64_t args[] = {source, g_callback_data};
  g_dispatcher->ExecuteInterrupt(thread->thread_state(), callback, args, 2);
  g_interrupts++;
}

uint32_t ReadMmio(void*, void*, uint32_t address) {
  const uint32_t index = (address & 0xFFFF) / 4;
  switch (index) {
    case 0x0F00: return 0x08100748;           // RB_EDRAM_TIMING
    case 0x0F01: return 0x0000200E;           // RB_BC_CONTROL
    case gpu::REG_D1MODE_V_COUNTER: return 720;
    case gpu::REG_INTERRUPT_STATUS: return 1;  // vblank
    case 0x1961: return (1280u << 16) | 720u;  // AVIVO_D1MODE_VIEWPORT_SIZE
    default: return gpu::ReadRegister(index);
  }
}

void WriteMmio(void*, void*, uint32_t address, uint32_t value) {
  const uint32_t index = (address & 0xFFFF) / 4;
  gpu::WriteRegister(index, value);
  if (index == gpu::REG_CP_RB_WPTR) gpu::WakeCommandProcessor();
}

class WebGraphics final : public rex::system::IGraphicsSystem {
 public:
  X_STATUS SetupPresentation(rex::ui::WindowedAppContext*) override { return X_STATUS_SUCCESS; }
  bool has_presentation() const override { return true; }

  X_STATUS SetupGuestGpu(rex::runtime::FunctionDispatcher* dispatcher,
                         rex::system::KernelState* kernel_state) override {
    g_dispatcher = dispatcher;
    dispatcher->memory()->AddVirtualMappedRange(0x7FC80000, 0xFFFF0000, 0x0000FFFF, this, ReadMmio, WriteMmio);
    gpu::renderer::Init();
    auto start = [&](const char* name, std::function<int()> entry) {
      auto thread = rex::system::object_ref<XHostThread>(new XHostThread(kernel_state, 128 * 1024, 0, std::move(entry)));
      thread->set_name(name);
      thread->Create();
      return thread;
    };
    command_processor_ = start("GPU Commands", [] { gpu::StartCommandProcessor(); return 0; });
    vblank_ = start("GPU VSync", [this] { VblankLoop(); return 0; });
    return X_STATUS_SUCCESS;
  }

  void SetInterruptCallback(uint32_t callback, uint32_t user_data) override {
    gpu::SetInterruptCallback(callback, user_data);
  }
  void InitializeRingBuffer(uint32_t ptr, uint32_t size_log2) override { gpu::SetRingBuffer(ptr, size_log2); }
  void EnableReadPointerWriteBack(uint32_t ptr, uint32_t block_size_log2) override {
    gpu::SetReadPointerWriteback(ptr, block_size_log2);
  }
  void Shutdown() override { running_ = false; }

 private:
  void VblankLoop() {
    using Clock = std::chrono::steady_clock;
    const auto period = std::chrono::nanoseconds(1'000'000'000 / 60);
    auto next = Clock::now() + period;
    auto stats = Clock::now() + std::chrono::seconds(5);
    uint64_t last_swaps = 0;
    uint32_t seen = 0;
    while (running_) {
      // The page counts the display's refreshes, at 60 Hz, in shared memory: a wait that ends when
      // notified is exact, where one that ends by its timeout can take 15 ms more (Windows' timers).
      uint32_t* ticks = __atomic_load_n(&g_pageVblanks, __ATOMIC_ACQUIRE);
      if (ticks) {
        if (__atomic_load_n(ticks, __ATOMIC_ACQUIRE) == seen)
          __builtin_wasm_memory_atomic_wait32(reinterpret_cast<int32_t*>(ticks), int32_t(seen), 25'000'000);
        const uint32_t count = __atomic_load_n(ticks, __ATOMIC_ACQUIRE);
        if (count != seen) {
          seen = count - seen > 4 ? count : seen + 1;
          next = Clock::now();
        }
      }
      auto now = Clock::now();
      if (now < next) {
        rex::thread::Sleep(std::chrono::duration_cast<std::chrono::microseconds>(next - now) + std::chrono::microseconds(1));
        continue;
      }
      next += period;
      if (now - next > period * 4) next = now + period;  // held up (a hidden tab, a long load)
      if (g_vblank_advanced.exchange(false) && !(g_swap_waits && NowNs() - g_last_swap_ns > kPeriodNs * 4 / 5)) continue;
      ++g_vblanks;
      Interrupt(gpu::INTERRUPT_SOURCE_VBLANK, 2);
      if (now >= stats) {
        stats = now + std::chrono::seconds(5);
        const uint64_t swaps = g_executed_swaps;
        std::fprintf(stderr, "[gpu] %.1f fps, %llu frames, %llu vblanks, %llu interrupts\n", double(swaps - last_swaps) / 5.0,
                     (unsigned long long)swaps, (unsigned long long)g_vblanks.load(), (unsigned long long)g_interrupts.load());
        last_swaps = swaps;
        static const bool verbose = std::getenv("FIFA_GPU_STATS") != nullptr;
        if (verbose) {
          gpu::LogCommandProcessorStats();
          gpu::renderer::LogStats();
        }
      }
    }
  }

  std::atomic<bool> running_{true};
  rex::system::object_ref<XHostThread> command_processor_, vblank_;
};
}  // namespace

namespace gpu {
uint32_t ReadRegister(uint32_t index) {
  if (index < kHostRegisters) return g_registers[index];
  return index < REGISTER_COUNT ? LoadBE32(GPU_MMIO_BEGIN + index * 4) : 0;
}

void WriteRegister(uint32_t index, uint32_t value) {
  if (index < kHostRegisters) g_registers[index] = value;
  else if (index < REGISTER_COUNT) StoreBE32(GPU_MMIO_BEGIN + index * 4, value);
  if (index >= REG_SCRATCH_REG0 && index < REG_SCRATCH_REG0 + 8) {
    const uint32_t scratch = index - REG_SCRATCH_REG0;
    if ((ReadRegister(REG_SCRATCH_UMSK) >> scratch) & 1)
      StoreBE32(GuestFromGpuAddress(ReadRegister(REG_SCRATCH_ADDR) + scratch * 4), value);
  }
}

void SetInterruptCallback(uint32_t callback, uint32_t user_data) {
  g_callback_data = user_data;
  g_callback = callback;
  Log("[gpu] interrupt callback %08X, %08X", callback, user_data);
}
// On the command processor's thread, itself a kernel thread: runs at once, so always "waited".
void RequestInterrupt(uint32_t source, uint32_t cpu, bool) { Interrupt(source, cpu); }
uint64_t VblankCount() { return g_vblanks; }
void WaitingForVblank(bool waiting) {
  g_swap_waits = waiting;
  const int64_t now = NowNs();
  if (waiting) {
    static const bool fixed = std::getenv("FIFA_FIXED_VBLANK") != nullptr;
    if (fixed || now - g_last_swap_ns < kPeriodNs + 300'000) return;
    g_vblank_advanced = true;
    ++g_vblanks;
    Interrupt(INTERRUPT_SOURCE_VBLANK, 2);
  }
  g_last_swap_ns = now;
}
void SetFrameLimit(uint32_t fps) { g_frame_limit = fps; }
void PaceFrame() {}
void HoldWhileSuspended() {}
void CountVdSwap(uint32_t, uint32_t, uint32_t) { g_vd_swaps++; }
void CountExecutedSwap() { g_executed_swaps++; }
}  // namespace gpu

namespace web {
std::unique_ptr<rex::system::IGraphicsSystem> CreateGraphicsSystem() { return std::make_unique<WebGraphics>(); }
}  // namespace web

// ---- crashott-pc's diagnostics.h ----
void Log(const char* format, ...) {
  char line[1024];
  va_list args;
  va_start(args, format);
  std::vsnprintf(line, sizeof line, format, args);
  va_end(args);
  std::fprintf(stderr, "%s\n", line);
}

void Fatal(const char* format, ...) {
  char line[1024];
  va_list args;
  va_start(args, format);
  std::vsnprintf(line, sizeof line, format, args);
  va_end(args);
  std::fprintf(stderr, "FATAL: %s\n", line);
  std::_Exit(134);
}
