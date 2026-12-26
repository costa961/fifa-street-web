// Included before every file of the recompiled game (tools/gen_ninja.py): its std::fma calls, one per
// fmadd / fmsub of the console's code, in line. See fma in libc_extra.c, which takes the rare cases.
#pragma once
#include <cmath>
#include <cstdint>
#include <cstring>
namespace std {
__attribute__((always_inline)) inline double web_fma(double x, double y, double z) {
  uint64_t a, b;
  memcpy(&a, &x, 8);
  memcpy(&b, &y, 8);
  // factors with a float's precision: the product is exact in double, the sum the only rounding
  return __builtin_expect(((a | b) & 0x1FFFFFFF) == 0, 1) ? x * y + z : ::fma(x, y, z);
}
}  // namespace std
#define fma web_fma
