#include "debug_log.h"

#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <set>
#include <string>
#include <thread>

#include <spdlog/sinks/base_sink.h>

#include <rex/ppc/context.h>
#include <rex/system/kernel_state.h>
#include <rex/system/thread_state.h>
#include <rex/system/xthread.h>

namespace web {
namespace {
using rex::system::XThread;

uint32_t Read32(uint32_t address) {
  return __builtin_bswap32(*reinterpret_cast<const volatile uint32_t*>(address));
}
bool OnStack(uint32_t sp) { return sp >= 0x20000000u && sp < 0xA0000000u && !(sp & 3); }

std::string Text(uint32_t address) {
  if (address < 0x10000000u) return std::to_string(address);
  std::string out;
  for (char c; out.size() < 200 && (c = *reinterpret_cast<const char*>(address + out.size())) != 0;) out += c >= 32 && c < 127 ? c : '?';
  return out;
}

// The return addresses: [r1] is the caller's stack pointer, the return address is 8 below it.
std::string Stack(const PPCContext& ctx, int depth = 14) {
  char text[32];
  std::snprintf(text, sizeof text, "lr %08X |", uint32_t(ctx.lr));
  std::string out = text;
  uint32_t sp = ctx.r1.u32;
  for (int i = 0; i < depth && OnStack(sp); i++) {
    const uint32_t caller = Read32(sp);
    if (caller <= sp || !OnStack(caller)) break;
    std::snprintf(text, sizeof text, " %08X", Read32(caller - 8));
    out += text;
    sp = caller;
  }
  return out;
}

// stdout, with the game's own assertions (trap instructions, which retail consoles ignore) reported
// once per place instead of every time.
class Sink final : public spdlog::sinks::base_sink<std::mutex> {
  void sink_it_(const spdlog::details::log_msg& msg) override {
    const std::string_view text(msg.payload.data(), msg.payload.size());
    if (text.starts_with("tw/td trap hit")) {
      auto* state = rex::runtime::ThreadState::Get();
      if (!state) return;
      const PPCContext& ctx = *state->context();
      if (traps_.size() >= 200 || !traps_.insert(uint32_t(ctx.lr)).second) return;
      std::fprintf(stdout, "[game] assertion, thread %u: %s\n", XThread::GetCurrentThreadId(), Stack(ctx).c_str());
      // The game's assertion handler (sub_826C3C80) keeps {expression, file, line...} at r30.
      if (uint32_t(ctx.lr) == 0x826C3CE4u)
        for (uint32_t i = 0; i < 3; i++)
          std::fprintf(stdout, "[game]   %s\n", Text(Read32(ctx.r30.u32 + 4 * i)).c_str());
      return;
    }
    spdlog::memory_buf_t line;
    formatter_->format(msg, line);
    std::fwrite(line.data(), 1, line.size(), stdout);
  }
  void flush_() override { std::fflush(stdout); }
  std::set<uint32_t> traps_;
};
}  // namespace

spdlog::sink_ptr CreateLogSink() {
  auto sink = std::make_shared<Sink>();
  sink->set_pattern("[%l] [%n] [t%t] %v");
  return sink;
}

void DumpThreads() {
  auto* kernel = rex::system::kernel_state();
  if (!kernel) return;
  std::fprintf(stderr, "[threads] ----\n");
  for (auto& thread : kernel->object_table()->GetObjectsByType<XThread>()) {
    if (!thread->is_guest_thread() || !thread->thread_state()) continue;
    if (!thread->is_running()) {
      std::fprintf(stderr, "[threads] %u %s: handle %08X, ended\n", thread->thread_id(), thread->name().c_str(), thread->handle());
      continue;
    }
    const PPCContext& ctx = *thread->thread_state()->context();
    std::fprintf(stderr, "[threads] %u %s: handle %08X, r3 %08X r29 %08X r30 %08X r31 %08X, %s\n", thread->thread_id(),
                 thread->name().c_str(), thread->handle(), ctx.r3.u32, ctx.r29.u32, ctx.r30.u32, ctx.r31.u32, Stack(ctx, 40).c_str());
  }
}

void StartDumpTimer() {
  const char* at = std::getenv("FIFA_DUMP_AT");
  if (!at) return;
  std::thread([text = std::string(at)] {
    const auto start = std::chrono::steady_clock::now();
    for (const char* p = text.c_str(); *p;) {
      char* end;
      const double t = std::strtod(p, &end);
      if (end == p) break;
      std::this_thread::sleep_until(start + std::chrono::duration_cast<std::chrono::steady_clock::duration>(std::chrono::duration<double>(t)));
      DumpThreads();
      p = *end ? end + 1 : end;
    }
  }).detach();
}
}  // namespace web
