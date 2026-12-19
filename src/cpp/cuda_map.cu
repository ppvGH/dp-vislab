#include <cuda_runtime.h>

#include "cuda_map.hpp"
#include "pendulum/first_turn.hpp"

#include <algorithm>
#include <limits>
#include <stdexcept>
#include <string>

namespace pendulum {
namespace {

constexpr unsigned threads_per_block = 128;

template <typename Real>
__global__ void advance_map(MapState<Real>* states, int* samples, int size, int first_row,
                            Real spacing, Real dt, int from, int to,
                            std::size_t count, Coefficients<Real> model)
{
    const std::size_t index = static_cast<std::size_t>(blockIdx.x) * blockDim.x + threadIdx.x;
    if (index >= count || (from != 0 && samples[index] != no_turn))
        return;

    FlipMapCell<Real> cell = from == 0
        ? FlipMapCell<Real>::at(first_row + static_cast<int>(index / size),
                      static_cast<int>(index % size), spacing)
        : FlipMapCell<Real>{states[index]};
    cell.advance(from, to, dt, model);
    if (cell.sample == no_turn)
        states[index] = cell.state;
    if (from == 0 || cell.sample != no_turn)
        samples[index] = cell.sample;
}

void check(cudaError_t status, const char* operation)
{
    if (status != cudaSuccess)
        throw std::runtime_error(std::string(operation) + " failed: " + cudaGetErrorString(status));
}

} // namespace

template <typename Real>
CudaMap<Real>::CudaMap(int size, int first_row, int rows, Real dt, const Coefficients<Real>& model)
    : size_(size), first_row_(first_row), dt_(dt), model_(model),
      count_(static_cast<std::size_t>(size) * rows)
{
    if (count_ > std::numeric_limits<std::size_t>::max() / sizeof(*states_))
        throw std::invalid_argument("Grid is too large");

    check(cudaMalloc(&states_, count_ * sizeof(*states_)), "CUDA state allocation");
    try {
        check(cudaMalloc(&samples_, count_ * sizeof(*samples_)), "CUDA result allocation");
    } catch (...) {
        cudaFree(states_);
        throw;
    }
}

template <typename Real>
CudaMap<Real>::~CudaMap()
{
    cudaFree(samples_);
    cudaFree(states_);
}

template <typename Real>
void CudaMap<Real>::advance(int from, int to, int* output)
{
    advance_batched(from, to, std::max(1, to - from), output);
}

template <typename Real>
void CudaMap<Real>::advance_batched(int from, int to, int batch_size, int* output)
{
    const auto blocks = static_cast<unsigned>((count_ + threads_per_block - 1) / threads_per_block);
    const Real spacing = (Real{2} * static_cast<Real>(pi)) / static_cast<Real>(size_);
    do {
        const int end = from + std::min(to - from, batch_size);
        advance_map<<<blocks, threads_per_block>>>(
            states_, samples_, size_, first_row_, spacing, dt_, from, end, count_, model_);
        check(cudaGetLastError(), "CUDA kernel launch");
        from = end;
    } while (from < to);

    check(cudaMemcpy(output, samples_, count_ * sizeof(*samples_), cudaMemcpyDeviceToHost),
          "CUDA result transfer");
}

template class CudaMap<float>;
template class CudaMap<double>;

} // namespace pendulum
