#pragma once

#include "pendulum/first_turn.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <mutex>
#include <stdexcept>
#include <pybind11/numpy.h>

namespace pendulum {

template <typename Backend>
class MapProgress {
public:
    MapProgress(int size, int first_row, int rows, double dt)
        : size_(size), rows_(rows), backend_(size, first_row, rows, dt)
    {
    }

    pybind11::array_t<int> advance(int steps)
    {
        pybind11::array_t<int> samples({rows_, size_});
        int* output = samples.mutable_data();
        const auto count = samples.size();
        {
            pybind11::gil_scoped_release release;
            const std::lock_guard lock(mutex_);
            if (steps < 0 || steps > std::numeric_limits<int>::max() - step_)
                throw std::invalid_argument("Invalid number of integration steps");
            if (failed_)
                throw std::runtime_error("Simulation cannot continue after a backend error");

            try {
                backend_.advance(step_, step_ + steps, output);
                if (std::find(output, output + count, nonfinite_trajectory) != output + count)
                    throw std::invalid_argument("Simulation produced a non-finite trajectory");
            } catch (...) {
                failed_ = true;
                throw;
            }
            step_ += steps;
        }
        return samples;
    }

private:
    int size_;
    int rows_;
    Backend backend_;
    std::mutex mutex_;
    int step_ = 0;
    bool failed_ = false;
};

template <typename Backend>
void bind_map_progress(pybind11::module_& module)
{
    using Progress = MapProgress<Backend>;
    pybind11::class_<Progress>(module, "MapProgress")
        .def(
            pybind11::init([](int size, int first_row, int rows, double dt) {
                if (size < 1 || first_row < 0 || first_row >= size
                    || rows < 1 || rows > size - first_row)
                    throw std::invalid_argument("Invalid range of map rows");

                if (!std::isfinite(dt) || dt <= 0.0)
                    throw std::invalid_argument("dt must be finite and positive");

                pybind11::gil_scoped_release release;
                return std::make_unique<Progress>(size, first_row, rows, dt);
            }),
            pybind11::arg("size"), pybind11::arg("first_row"),
            pybind11::arg("rows"), pybind11::arg("dt"))
        .def("advance", &Progress::advance, pybind11::arg("steps"));
}

} // namespace pendulum
