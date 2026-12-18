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

option(DP_VISLAB_ENABLE_CUDA "Build the optional CUDA map backend" OFF)

if(BUILD_PY AND DP_VISLAB_ENABLE_CUDA)
    enable_language(CUDA)
    pybind11_add_module(_cuda NO_EXTRAS
        src/cpp/cuda_bindings.cpp
        src/cpp/cuda_map.cu
    )
    target_link_libraries(_cuda PRIVATE pendulum_core)
    target_compile_options(_cuda PRIVATE $<$<COMPILE_LANGUAGE:CUDA>:--fmad=false>)
    set_target_properties(_cuda PROPERTIES
        CUDA_STANDARD 17
        CUDA_STANDARD_REQUIRED YES
        CUDA_RUNTIME_LIBRARY Static
    )
    install(TARGETS _cuda
        LIBRARY DESTINATION dp_vislab
        RUNTIME DESTINATION dp_vislab
    )
endif()

# Testing
include(CTest)
option(DP_VISLAB_ENABLE_COVERAGE "Enable GCC coverage for the native tests" OFF)

if(BUILD_TESTING)
    add_executable(test_core tests/test_core.cpp)
    target_link_libraries(test_core PRIVATE pendulum_core)

    if(DP_VISLAB_ENABLE_COVERAGE)
        if(NOT CMAKE_CXX_COMPILER_ID STREQUAL "GNU")
            message(FATAL_ERROR "Native test coverage requires GCC")
        endif()

        target_compile_options(test_core PRIVATE --coverage -O0)
        target_link_options(test_core PRIVATE --coverage)
    endif()

    add_test(NAME equilibrium_stays_at_rest COMMAND test_core)
    add_test(NAME map_stops_at_first_flip COMMAND test_core first-flip)
    add_test(NAME parameterized_models COMMAND test_core models)
endif()
