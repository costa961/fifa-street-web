# Renderer of the browser build

- `runtime/`: the API-agnostic Xenos renderer of [crashott-pc](https://github.com/VitoMiguelF/crashott-pc)
  (commit 8ee8b4e, MIT, `LICENSE-crashott-pc`) with Crash-OTT-web's changes, and the headers it includes.
  Only the files FIFA Street's build compiles are here. Local changes are marked `FIFA`.
- `web/`: Crash-OTT-web's recorder (`rhi_webgpu.cpp`, contract `webgpu_proto.h`) and WGSL shader translator.
- `thirdparty/smaa`: SMAA's lookup tables and shader.
- `../runtime/web_graphics.cpp` connects it to ReXGlue's kernel (`IGraphicsSystem`).
