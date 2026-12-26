// Controllers for the browser build (web_input.cpp).
#pragma once
#include <memory>
#include <rex/input/input_driver.h>

namespace web {
std::unique_ptr<rex::input::InputDriver> CreateInputDriver();
}
