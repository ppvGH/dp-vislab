#include <cuda_runtime.h>

#include "cuda_map.hpp"
#include "pendulum/first_turn.hpp"

#include <limits>
#include <stdexcept>
#include <string>

namespace pendulum {
namespace {

constexpr unsigned threads_per_block = 128;

__global__ void advance_map(MapCell* cells, int* samples, int size, int first_row,
                            double spacing, double dt, int from, int to,
                            std::size_t count)
{
    const std::size_t index = static_cast<std::size_t>(blockIdx.x) * blockDim.x + threadIdx.x;
    if (index >= count)
        return;

    MapCell cell = from == 0
        ? MapCell::at(first_row + static_cast<int>(index / size),
                      static_cast<int>(index % size), spacing)
        : cells[index];
    cell.advance(from, to, dt);
    cells[index] = cell;
    samples[index] = cell.sample;
}

void check(cudaError_t status, const char* operation)
{
    if (status != cudaSuccess)
        throw std::runtime_error(std::string(operation) + " failed: " + cudaGetErrorString(status));
}

} // namespace

CudaMap::CudaMap(int size, int first_row, int rows, double dt)
    : size_(size), first_row_(first_row), dt_(dt),
      count_(static_cast<std::size_t>(size) * rows)
{
    if (count_ > std::numeric_limits<std::size_t>::max() / sizeof(*cells_))
        throw std::invalid_argument("Grid is too large");

    check(cudaMalloc(&cells_, count_ * sizeof(*cells_)), "CUDA state allocation");
    try {
        check(cudaMalloc(&samples_, count_ * sizeof(*samples_)), "CUDA result allocation");
    } catch (...) {
        cudaFree(cells_);
        throw;
    }
}

CudaMap::~CudaMap()
{
    cudaFree(samples_);
    cudaFree(cells_);
}

void CudaMap::advance(int from, int to, int* output)
{
    const auto blocks = static_cast<unsigned>((count_ + threads_per_block - 1) / threads_per_block);
    const double spacing = 2.0 * pi / size_;
    advance_map<<<blocks, threads_per_block>>>(
        cells_, samples_, size_, first_row_, spacing, dt_, from, to, count_);
    check(cudaGetLastError(), "CUDA kernel launch");
    check(cudaMemcpy(output, samples_, count_ * sizeof(*samples_), cudaMemcpyDeviceToHost),
          "CUDA result transfer");
}

} // namespace pendulum
