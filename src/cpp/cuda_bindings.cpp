#include "cuda_map.hpp"
#include "map_bindings.hpp"

namespace {

template <typename Real>
void bind_cuda_map(pybind11::module_& module, const char* name)
{
    using Map = pendulum::CudaMap<Real>;
    pendulum::bind_map_progress<Map>(module, name).def(
        "advance_batched", &pendulum::MapProgress<Map>::advance_batched,
        pybind11::arg("steps"), pybind11::arg("batch_size"));
}

} // namespace

PYBIND11_MODULE(_cuda, module)
{
    bind_cuda_map<double>(module, "MapProgress");
    bind_cuda_map<float>(module, "MapProgress32");
}
