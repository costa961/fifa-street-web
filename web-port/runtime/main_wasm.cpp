// Start of the browser build: what ReXGlue's desktop application (src/ui/rex_app.cpp) does, without
// a window. /game is the player's extracted disc, /userdata holds saves and settings.
#include <cstdio>
#include <cstdlib>
#include <filesystem>
#include <memory>
#include <string>

#include <rex/cvar.h>
#include <rex/image_info.h>
#include <rex/input/input_system.h>
#include <rex/kernel/crt/heap.h>
#include <rex/kernel/init.h>
#include <rex/logging.h>
#include <rex/runtime.h>
#include <rex/system/kernel_state.h>
#include <rex/system/xthread.h>

#include "debug_log.h"
#include "web_audio.h"
#include "web_graphics.h"
#include "web_input.h"

extern const rex::PPCImageInfo PPCImageConfig;
REXCVAR_DECLARE(uint32_t, rexcrt_heap_size_mb);

int main(int argc, char** argv) {
  setenv("CRASH_TEXTURE_WATCH", "0", 0);  // no page protection here: textures are checked by content
  std::string level = "warn";
  for (int i = 1; i < argc; ++i) {
    std::string arg = argv[i];
    if (arg.rfind("--", 0) != 0) continue;
    const size_t eq = arg.find('=');
    const std::string name = arg.substr(2, eq == std::string::npos ? eq : eq - 2);
    const std::string value = eq == std::string::npos ? "true" : arg.substr(eq + 1);
    if (name == "log") level = value;
    else if (!rex::cvar::SetFlagByName(name, value)) std::fprintf(stderr, "unknown setting %s\n", name.c_str());
  }
  auto log = rex::BuildLogConfig(nullptr, level, {});
  log.extra_sinks.push_back(web::CreateLogSink());
  rex::InitLogging(log);

  std::error_code ec;
  std::filesystem::create_directories("/userdata/cache", ec);
  rex::Runtime runtime("/game", "/userdata", {}, "/userdata/cache");
  rex::RuntimeConfig config;
  config.graphics = web::CreateGraphicsSystem();
  config.audio_factory = REX_AUDIO_BACKEND(web::WebAudioSystem);
  config.input_factory = [](bool tool_mode) -> std::unique_ptr<rex::system::IInputSystem> {
    auto input = rex::input::CreateDefaultInputSystem(tool_mode);
    auto pads = web::CreateInputDriver();
    pads->Setup();
    input->AddDriver(std::move(pads));
    return input;
  };
  config.kernel_init = rex::kernel::InitializeKernel;

  if (XFAILED(runtime.Setup(PPCImageConfig, std::move(config)))) return 2;
  if (PPCImageConfig.register_modules) PPCImageConfig.register_modules(runtime.kernel_state());
  if (XFAILED(runtime.LoadXexImage("game:\\default.xex"))) return 3;
  if (PPCImageConfig.rexcrt_heap &&
      !rex::kernel::crt::InitHeap(REXCVAR_GET(rexcrt_heap_size_mb), runtime.memory())) return 4;
  // The game uses texture fetch constants tagged invalid whose fields are good (fifastreet_app.h).
  rex::cvar::SetFlagByName("gpu_allow_invalid_fetch_constants", "true");

  auto main_thread = runtime.PrepareModuleLaunch();
  if (!main_thread) return 5;
  std::fprintf(stderr, "[web] starting the game\n");
  web::StartDumpTimer();
  main_thread->Resume();
  main_thread->Wait(0, 0, 0, nullptr);
  std::fprintf(stderr, "[web] the game's main thread ended\n");
  std::_Exit(0);
}
