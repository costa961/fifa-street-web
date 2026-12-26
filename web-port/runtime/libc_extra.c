// What ReXGlue's POSIX code calls and wasi-libc lacks.
#include <math.h>
#include <stddef.h>
#include <stdint.h>
#include <string.h>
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

// The recompiled fmadd / fmsub family calls this one all the time (the sound mixer's filters above all).
// WebAssembly has no such instruction and the C library's version works on integers, many times slower.
// Factors with the precision of a float, nearly all of them, have an exact product in double precision:
// the sum is then the only rounding, as it should be. For the others the product's and the sum's
// errors are computed (Dekker, Knuth) and added.
double fma(double x, double y, double z)
{
    uint64_t a, b;
    memcpy(&a, &x, 8);
    memcpy(&b, &y, 8);
    const double product = x * y, sum = product + z;
    if (((a | b) & 0x1FFFFFFF) == 0 || !(fabs(x) < 0x1p500 && fabs(y) < 0x1p500 && fabs(product) > 0x1p-900 && fabs(sum) < 0x1p1000))
        return sum;
    const double p = x * 0x1.0000002p27, q = y * 0x1.0000002p27;
    const double xh = p - (p - x), xl = x - xh, yh = q - (q - y), yl = y - yh;
    const double productError = ((xh * yh - product) + xh * yl + xl * yh) + xl * yl;
    const double t = sum - product, sumError = (product - (sum - t)) + (z - t);
    return sum + (productError + sumError);
}
