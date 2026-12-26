#pragma once
#include <memory>
#include <rex/system/interfaces/graphics.h>

namespace web {
std::unique_ptr<rex::system::IGraphicsSystem> CreateGraphicsSystem();
}
