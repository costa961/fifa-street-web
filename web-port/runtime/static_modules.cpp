// The recompiled guest DLLs, linked into the one wasm module. ReXGlue loads each of them as a shared
// library (kernel_state.cpp); here DynamicLibrary (dynlib_posix.cpp, wasm branch) looks them up in
// this table. tools/wasm_recomp.sh renames what every module defines under the same name.
#include <cstring>

#include <rex/image_info.h>

namespace rex::runtime { class IModuleRegistrar; }

extern "C" {
void ReXModule_Register_fifa(rex::runtime::IModuleRegistrar*);
const rex::PPCImageInfo* ReXModule_GetImageInfo_fifa();
void ReXModule_Register_comp(rex::runtime::IModuleRegistrar*);
const rex::PPCImageInfo* ReXModule_GetImageInfo_comp();
}

namespace {
struct StaticModule {
  const char* name;  // part of the shared library's name
  void* register_functions;
  void* image_info;
};
const StaticModule kModules[] = {
    {"fifadllzf_xex", reinterpret_cast<void*>(&ReXModule_Register_fifa),
     reinterpret_cast<void*>(&ReXModule_GetImageInfo_fifa)},
    {"FootballCompEngzf_xex", reinterpret_cast<void*>(&ReXModule_Register_comp),
     reinterpret_cast<void*>(&ReXModule_GetImageInfo_comp)},
};
}  // namespace

extern "C" void* rex_static_library(const char* path) {
  for (const auto& m : kModules)
    if (std::strstr(path, m.name)) return const_cast<StaticModule*>(&m);
  return nullptr;
}

extern "C" void* rex_static_symbol(void* library, const char* symbol) {
  const auto* m = static_cast<const StaticModule*>(library);
  if (!std::strcmp(symbol, "ReXModule_Register")) return m->register_functions;
  if (!std::strcmp(symbol, "ReXModule_GetImageInfo")) return m->image_info;
  return nullptr;
}
