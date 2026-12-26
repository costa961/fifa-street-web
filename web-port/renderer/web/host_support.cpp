// The parts of crashott-pc's runtime its renderer calls and this build does not have: settings (from
// the page, by environment), clocks, paths. renderer_stubs.cpp has the PC build's screens.
#include "fs/vfs.h"
#include "kernel/input.h"
#include "kernel/memory.h"
#include "paths.h"
#include "platform/platform.h"
#include "settings/direct_boot.h"
#include "settings/settings.h"
#include "settings/skip_cinematics.h"

#include <algorithm>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <mutex>
#include <thread>

bool Memory::IsPhysicalView(uint32_t guest) const { return guest >= PHYSICAL_VIEW_A; }
bool Memory::IsInGuestRange(const void* host) const { return uintptr_t(host) >= 0x20000000u; }

namespace boot
{
    bool ParseAnchored(const char*&, double, Anchored&) { return false; }
    int64_t Resolve(const Anchored& time) { return time.offsetMs; }
}
namespace cutscenes
{
    void Draw(uint32_t, uint32_t) {}
    bool VideoPlaying() { return false; }
}
namespace input
{
    int64_t ClockMs() { return int64_t(plat::TickCountMs()); }
    RecordStatus Status() { return {}; }
}
namespace paths
{
    const std::filesystem::path& ExeDir() { static const std::filesystem::path dir = "/userdata"; return dir; }
}
namespace vfs
{
    const std::filesystem::path& UserDataDir() { static const std::filesystem::path dir = "/userdata/cache"; return dir; }
    const std::filesystem::path& GameDir() { static const std::filesystem::path dir = "/game"; return dir; }
    const std::vector<ModInfo>& Mods() { static const std::vector<ModInfo> none; return none; }
}

namespace plat
{
    uint64_t PerfCounter() { return uint64_t(std::chrono::steady_clock::now().time_since_epoch().count()); }
    uint64_t PerfFrequency() { return uint64_t(std::chrono::steady_clock::period::den) / std::chrono::steady_clock::period::num; }
    uint64_t TickCountMs()
    {
        static const auto start = std::chrono::steady_clock::now();
        return uint64_t(std::chrono::duration_cast<std::chrono::milliseconds>(std::chrono::steady_clock::now() - start).count());
    }
    void AddFaultHandler(FaultHandler) {}
    bool ProtectMemory(void*, size_t, PageAccess) { return true; }
    void SetCurrentThreadName(const char*) {}
    void SetCurrentThreadPriority(ThreadPriority) {}
    void SetEnvironment(const char* name, const char* value) { value ? setenv(name, value, 1) : unsetenv(name); }
    void ShowMessageBox(const char* title, const char* text, MessageKind, void*) { std::fprintf(stderr, "%s: %s\n", title, text); }
    bool DesktopDisplayMode(int& width, int& height, int& refreshHz) { width = 1280, height = 720, refreshHz = 60; return true; }
    void ExitProcess(uint32_t code) { std::_Exit(int(code)); }
}

// The game renders 16:9; the page's start options set the internal height and the picture.
namespace settings
{
    namespace
    {
        std::mutex g_mutex;
        int Number(const char* name, int fallback, int low, int high)
        {
            const char* text = getenv(name);
            return text && *text ? std::clamp(atoi(text), low, high) : fallback;
        }
        Values FromEnvironment()
        {
            Values v;
            v.aspect = Aspect::R16_9;
            v.renderHeight = Number("FIFA_RESOLUTION", 720, 360, 2160);
            v.gamma = Number("FIFA_GAMMA", 100, 50, 150);
            v.saturation = Number("FIFA_SATURATION", 100, 0, 200);
            v.anisotropy = Number("FIFA_ANISOTROPY", 8, 1, 16);
            v.fpsLimit = 60;
            v.hdTextures = false;
            v.ps2MojoColors = false;
            const std::string aa = getenv("FIFA_AA") ? getenv("FIFA_AA") : "off";
            v.antiAliasing = aa == "smaa" ? AntiAliasing::Smaa : aa == "fxaa" ? AntiAliasing::Fxaa : AntiAliasing::Off;
            return v;
        }
        Values& Current()
        {
            static Values values = FromEnvironment();
            return values;
        }
    }
    Controls::Controls() {}  // the PC build's key bindings: the page has its own
    Values Get() { std::lock_guard lock(g_mutex); return Current(); }
    void Set(const Values& values) { std::lock_guard lock(g_mutex); Current() = values; }
    void Save() {}
    const Values& AtStartup() { static const Values values = Get(); return values; }
    void RendererApplied(int, Aspect, Upscaler, UpscalerQuality) {}
    const Resolution& ResolutionOf(Aspect, int height)
    {
        static const Resolution list[] = { { "1280x720", 1280, 720 }, { "1600x900", 1600, 900 }, { "1920x1080", 1920, 1080 },
                                           { "2560x1440", 2560, 1440 }, { "3840x2160", 3840, 2160 } };
        const Resolution* best = &list[0];
        for (const Resolution& r : list)
            if (std::abs(r.height - height) < std::abs(best->height - height))
                best = &r;
        return *best;
    }
    float RenderScale() { return float(ResolutionOf(Aspect::R16_9, Get().renderHeight).height) / 720.0f; }
    float RenderAspect() { return 16.0f / 9.0f; }
    float SceneScale() { return 1.0f; }
    float UpscalerRatio(UpscalerQuality) { return 1.0f; }
    const char* UpscalerQualityName(UpscalerQuality) { return "native"; }
    const char* OverlayModeName(OverlayMode) { return "off"; }
    bool ParseOverlayMode(const std::string&, OverlayMode&) { return false; }
}
