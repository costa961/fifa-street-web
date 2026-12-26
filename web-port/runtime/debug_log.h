// Log output of the browser build, and guest stack dumps (debug_log.cpp).
#pragma once
#include <spdlog/sinks/sink.h>

namespace web {
spdlog::sink_ptr CreateLogSink();
// Every guest thread's call stack, on stderr.
void DumpThreads();
// FIFA_DUMP_AT="30,60": DumpThreads at those seconds.
void StartDumpTimer();
}  // namespace web
