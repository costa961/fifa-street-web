// What the kernel uses of ReXGlue's desktop UI. The page owns the window: there is no ImGui drawer
// (Runtime::imgui_drawer() is null), so the kernel's dialogs answer with their default choice.
#include <rex/cvar.h>
#include <rex/ui/guide_font.h>
#include <rex/ui/imgui_dialog.h>
#include <rex/ui/imgui_drawer.h>

REXCVAR_DEFINE_INT32(window_width, 0, "UI/Window", "Unused in the browser");
REXCVAR_DEFINE_INT32(window_height, 0, "UI/Window", "Unused in the browser");
REXCVAR_DEFINE_INT32(video_mode_width, 1280, "Display", "Guest video mode width in pixels").range(640, 0x0FFF);
REXCVAR_DEFINE_INT32(video_mode_height, 720, "Display", "Guest video mode height in pixels").range(480, 0x0FFF);
REXCVAR_DEFINE_STRING(resolution, "", "Display", "Guest video mode preset (720p, 1080p, ...)");
REXCVAR_DEFINE_DOUBLE(video_mode_refresh_rate, 60.0, "Display", "Guest video mode refresh rate in Hz").range(24.0, 240.0);

namespace rex::ui {
ImFont* g_guide_font = nullptr;
ImFont* g_guide_font_light = nullptr;
void ImGuiDrawer::AddDialog(ImGuiDialog*) {}
void ImGuiDrawer::RemoveDialog(ImGuiDialog*) {}
}  // namespace rex::ui
