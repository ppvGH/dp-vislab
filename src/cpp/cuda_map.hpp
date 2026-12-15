#pragma once

#include <cstddef>

namespace pendulum {

template <typename Real> struct MapState;

template <typename Real>
class CudaMap {
public:
    using Scalar = Real;

    CudaMap(int size, int first_row, int rows, Real dt);
    ~CudaMap();

    CudaMap(const CudaMap&) = delete;
    CudaMap& operator=(const CudaMap&) = delete;

    void advance(int from, int to, int* output);
    void advance_batched(int from, int to, int batch_size, int* output);

private:
    int size_;
    int first_row_;
    Real dt_;
    std::size_t count_;
    MapState<Real>* states_ = nullptr;
    int* samples_ = nullptr;
};

extern template class CudaMap<float>;
extern template class CudaMap<double>;

} // namespace pendulum
