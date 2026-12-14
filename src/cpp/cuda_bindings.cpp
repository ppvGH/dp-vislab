#include "cuda_map.hpp"
#include "map_bindings.hpp"

PYBIND11_MODULE(_cuda, module)
{
    pendulum::bind_map_progress<pendulum::CudaMap>(module);
}
