cmake_minimum_required(VERSION 3.20)
project(dp_vislab LANGUAGES CXX)

add_library(pendulum_core INTERFACE)
target_include_directories(pendulum_core INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_compile_features(pendulum_core INTERFACE cxx_std_17)

include(CTest)
if(BUILD_TESTING)
    add_executable(test_core tests/test_core.cpp)
    target_link_libraries(test_core PRIVATE pendulum_core)
    add_test(NAME equilibrium_stays_at_rest COMMAND test_core)
endif()