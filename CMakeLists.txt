cmake_minimum_required(VERSION 3.20)
project(dp_vislab LANGUAGES CXX)

# Core interface
add_library(pendulum_core INTERFACE)
target_include_directories(pendulum_core INTERFACE "${CMAKE_CURRENT_SOURCE_DIR}/include")
target_compile_features(pendulum_core INTERFACE cxx_std_17)

# Python bindings
option(BUILD_PY "Build the Python extension" ON)

if(BUILD_PY)
    set(PYBIND11_FINDPYTHON ON)
    find_package(Python REQUIRED COMPONENTS Interpreter Development.Module)
    find_package(pybind11 CONFIG REQUIRED)

    pybind11_add_module(_core src/cpp/bindings.cpp)
    target_link_libraries(_core PRIVATE pendulum_core)

    install(TARGETS _core
        LIBRARY DESTINATION dp_vislab
        RUNTIME DESTINATION dp_vislab
    )
endif()

# Testing
include(CTest)
if(BUILD_TESTING)
    add_executable(test_core tests/test_core.cpp)
    target_link_libraries(test_core PRIVATE pendulum_core)
    add_test(NAME equilibrium_stays_at_rest COMMAND test_core)
endif()

