#pragma once

#include <cstddef>

namespace pendulum {

struct MapCell;

class CudaMap {
public:
    CudaMap(int size, int first_row, int rows, double dt);
    ~CudaMap();

    CudaMap(const CudaMap&) = delete;
    CudaMap& operator=(const CudaMap&) = delete;

    void advance(int from, int to, int* output);

private:
    int size_;
    int first_row_;
    double dt_;
    std::size_t count_;
    MapCell* cells_ = nullptr;
    int* samples_ = nullptr;
};

} // namespace pendulum
