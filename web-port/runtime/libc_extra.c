// What ReXGlue's POSIX code calls and wasi-libc lacks.
#include <stddef.h>
// The emulated mmap is a private copy of the file; nothing in the game's path maps one for writing.
int msync(void* address, size_t length, int flags)
{
    (void)address; (void)length; (void)flags;
    return 0;
}
// FFmpeg's temporary file helper names it; nothing calls it.
char* tempnam(const char* directory, const char* prefix)
{
    (void)directory; (void)prefix;
    return 0;
}
