// The special teams (African All Stars, Euro All Stars... in Select Team), open from the start: the game keeps
// each locked until it is beaten in World Tour. Everything else World Tour gives stays to be won.
// FIFA_UNLOCK_TEAMS=0 leaves the game's own locks.
#include <cstdlib>

#include <rex/hook.h>

REX_EXTERN(__imp__sub_82C72BE0);

// Unlockables::IsLocked(this = r3, type = r4, id = r5)
REX_HOOK_RAW(sub_82C72BE0) {
  constexpr uint32_t kTeam = 4;
  static const bool enabled = [] {
    const char* value = std::getenv("FIFA_UNLOCK_TEAMS");
    return !(value && value[0] == '0');
  }();
  if (enabled && ctx.r4.u32 == kTeam) {
    ctx.r3.u64 = 0;
    return;
  }
  __imp__sub_82C72BE0(ctx, base);
}
