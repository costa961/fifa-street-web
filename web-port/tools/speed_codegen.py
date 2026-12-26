#!/usr/bin/env python3
"""speed_codegen.py REXGLUE_SRC: two loops of the code generator visit every function of the game for
every function (hundreds of thousands squared: about an hour). Same results through an index."""
import sys
from pathlib import Path
SRC = Path(sys.argv[1])

def edit(path, marker, changes):
    p = SRC / path; s = p.read_text()
    if marker in s: return
    for old, new in changes:
        assert s.count(old) == 1, f'{path} is not the expected revision: {old[:60]!r}'
        s = s.replace(old, new)
    p.write_text(s)

# 1. The report about configured boundaries: a sorted list instead of the whole graph each time.
edit('src/codegen/phase_validate.cpp', 'sorted_functions', (
    ('using rex::memory::load_and_swap;\n', '#include <algorithm>\n#include <utility>\n#include <vector>\n\nusing rex::memory::load_and_swap;\n'),
    ('  for (const auto& [addr, fc] : ctx.Config().functions) {\n    if (fc.isChunk())',
     '  std::vector<std::pair<uint32_t, const FunctionNode*>> sorted_functions;\n'
     '  for (const auto& [a, n] : graph.functions()) sorted_functions.emplace_back(a, &*n);\n'
     '  std::sort(sorted_functions.begin(), sorted_functions.end());\n\n'
     '  for (const auto& [addr, fc] : ctx.Config().functions) {\n    if (fc.isChunk())'),
    ('    for (const auto& [otherAddr, other] : graph.functions()) {\n      if (otherAddr <= addr || otherAddr >= addr + declared)\n        continue;\n',
     '    for (auto it = std::upper_bound(sorted_functions.begin(), sorted_functions.end(), addr,\n'
     '                                    [](uint32_t a, const auto& f) { return a < f.first; });\n'
     '         it != sorted_functions.end() && it->first < addr + declared; ++it) {\n'
     '      const auto& [otherAddr, other] = *it;\n')))

# 2. A new function resolves the jumps that wait for its address: ask only the functions that have one.
edit('include/rex/codegen/function_graph.h', 'jumpWaiters_', (
    ('  std::unordered_map<uint32_t, bool> functionHasXrefs_;',
     '  std::unordered_multimap<uint32_t, uint32_t> jumpWaiters_;  // jump target -> entry of the function that waits\n'
     '  std::unordered_map<uint32_t, bool> functionHasXrefs_;'),))
edit('src/codegen/function_graph.cpp', 'jumpWaiters_', (
    ('  node->addUnresolvedJump(site, target, isCall, conditional);\n',
     '  node->addUnresolvedJump(site, target, isCall, conditional);\n  jumpWaiters_.emplace(target, entry);\n'),
    ('  for (auto& [base, node] : functions_) {\n    if (node.get() != newFunction && node->isPending()) {\n',
     '  auto [first, last] = jumpWaiters_.equal_range(newFunction->base());\n'
     '  for (auto it = first; it != last; ++it) {\n    auto* node = getFunction(it->second);\n'
     '    if (node && node != newFunction && node->isPending()) {\n')))

# 3. Gap functions that lie inside another function: go through each function's blocks once.
edit('src/codegen/phase_gapfill.cpp', 'gapAddresses', (
    ('''  for (const auto& [addr, node] : graph.functions()) {
    if (node->authority() != FunctionAuthority::GAP_FILL)
      continue;

    for (const auto& [otherAddr, otherNode] : graph.functions()) {
      if (otherAddr == addr)
        continue;
      if (!otherNode->containsAddress(addr))
        continue;

      // This GAP_FILL is inside another function's blocks
      if (otherNode->authority() != FunctionAuthority::GAP_FILL) {
        // Absorbed by higher authority - remove
        toRemove.push_back(addr);
        break;
      } else if (otherAddr < addr) {
        // Both GAP_FILL, other has lower address - it survives
        toRemove.push_back(addr);
        break;
      }
    }
  }
''', '''  std::vector<uint32_t> gapAddresses;
  for (const auto& [addr, node] : graph.functions()) {
    if (node->authority() == FunctionAuthority::GAP_FILL)
      gapAddresses.push_back(addr);
  }
  std::sort(gapAddresses.begin(), gapAddresses.end());

  std::unordered_set<uint32_t> absorbed;
  for (const auto& [otherAddr, otherNode] : graph.functions()) {
    // Absorbed by a higher authority, or by a GAP_FILL with a lower address (which survives)
    auto absorbRange = [&, owner = otherAddr, other = &*otherNode](uint32_t start, uint32_t size) {
      for (auto it = std::lower_bound(gapAddresses.begin(), gapAddresses.end(), start);
           it != gapAddresses.end() && *it - start < size; ++it) {
        if (*it != owner && other->containsAddress(*it) &&
            (other->authority() != FunctionAuthority::GAP_FILL || owner < *it))
          absorbed.insert(*it);
      }
    };
    if (otherNode->blocks().empty())
      absorbRange(otherNode->base(), otherNode->size());
    for (const auto& block : otherNode->blocks())
      absorbRange(block.base, block.size);
  }
  toRemove.assign(absorbed.begin(), absorbed.end());
'''),
    ('namespace rex::codegen {', '#include <algorithm>\n#include <unordered_set>\n#include <vector>\n\nnamespace rex::codegen {')))
