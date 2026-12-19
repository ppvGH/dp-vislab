#pragma once

#include "pendulum/first_turn.hpp"

#include <algorithm>
#include <cmath>
#include <limits>
#include <memory>
#include <mutex>
#include <optional>
#include <stdexcept>
#include <pybind11/numpy.h>
#include <pybind11/stl.h>

namespace pendulum {

using RodParameters = std::array<double, 4>;
using ModelParameters = std::array<RodParameters, 2>;

template <typename Real>
Coefficients<Real> binding_coefficients(const std::optional<ModelParameters>& model)
{
    if (!model)
        return {};

    const auto rod = [](const RodParameters& values) {
        return Rod<double>{values[0], values[1], values[2], values[3]};
    };
    const auto [a, b, c, g1, g2] = model_coefficients(rod((*model)[0]), rod((*model)[1]));
    const Coefficients<Real> typed{
        static_cast<Real>(a), static_cast<Real>(b), static_cast<Real>(c),
        static_cast<Real>(g1), static_cast<Real>(g2),
    };
    validate_coefficients(typed);
    return typed;
}

template <typename Backend>
class MapProgress {
public:
    using Real = typename Backend::Scalar;

    MapProgress(int size, int first_row, int rows, Real dt, const Coefficients<Real>& model)
        : size_(size), rows_(rows), backend_(size, first_row, rows, dt, model)
    {
    }

    pybind11::array_t<int> advance(int steps)
    {
        return collect(steps, [this](int from, int to, int* output) {
            backend_.advance(from, to, output);
        });
    }

    pybind11::array_t<int> advance_batched(int steps, int batch_size)
    {
        if (batch_size <= 0)
            throw std::invalid_argument("Batch size must be positive");
        return collect(steps, [this, batch_size](int from, int to, int* output) {
            backend_.advance_batched(from, to, batch_size, output);
        });
    }

private:
    template <typename Advance>
    pybind11::array_t<int> collect(int steps, Advance integrate)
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
                integrate(step_, step_ + steps, output);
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

    int size_;
    int rows_;
    Backend backend_;
    std::mutex mutex_;
    int step_ = 0;
    bool failed_ = false;
};

template <typename Backend>
auto bind_map_progress(pybind11::module_& module, const char* name)
{
    using Progress = MapProgress<Backend>;
    pybind11::class_<Progress> binding(module, name);
    binding
        .def(
            pybind11::init([](int size, int first_row, int rows, double dt,
                              const std::optional<ModelParameters>& model) {
                if (size < 1 || first_row < 0 || first_row >= size
                    || rows < 1 || rows > size - first_row)
                    throw std::invalid_argument("Invalid range of map rows");

                const auto typed_dt = static_cast<typename Backend::Scalar>(dt);
                if (!std::isfinite(typed_dt) || typed_dt <= 0)
                    throw std::invalid_argument("dt must be finite and positive in the selected precision");

                const auto coefficients = binding_coefficients<typename Backend::Scalar>(model);
                pybind11::gil_scoped_release release;
                return std::make_unique<Progress>(size, first_row, rows, typed_dt, coefficients);
            }),
            pybind11::arg("size"), pybind11::arg("first_row"),
            pybind11::arg("rows"), pybind11::arg("dt"), pybind11::kw_only(),
            pybind11::arg("model") = pybind11::none())
        .def("advance", &Progress::advance, pybind11::arg("steps"));
    return binding;
}

} // namespace pendulum
