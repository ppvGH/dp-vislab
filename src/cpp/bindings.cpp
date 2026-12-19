#include "map_bindings.hpp"

#include <algorithm>
#include <cstddef>
#include <string_view>
#include <pybind11/numpy.h>

namespace py = pybind11;

namespace {

template <typename Real>
class CpuMap {
public:
    using Scalar = Real;

    CpuMap(int size, int first_row, int rows, Real dt, const pendulum::Coefficients<Real>& model)
        : dt_(dt), model_(model)
    {
        const Real spacing = (Real{2} * static_cast<Real>(pendulum::pi)) / static_cast<Real>(size);
        cells_.reserve(static_cast<std::size_t>(size) * rows);
        for (int row = first_row; row < first_row + rows; ++row)
            for (int column = 0; column < size; ++column)
                cells_.push_back(pendulum::FlipMapCell<Real>::at(row, column, spacing));
    }

    void advance(int from, int to, int* output)
    {
        for (auto& cell : cells_) {
            cell.advance(from, to, dt_, model_);
            *output++ = cell.sample;
        }
    }

private:
    std::vector<pendulum::FlipMapCell<Real>> cells_;
    Real dt_;
    pendulum::Coefficients<Real> model_;
};

template <typename Real>
py::tuple simulate_arrays(const pendulum::State<double>& initial, double dt, int steps,
                          bool include_flip, const std::optional<pendulum::ModelParameters>& model)
{
    pendulum::State<Real> typed_initial;
    std::transform(initial.begin(), initial.end(), typed_initial.begin(),
                   [](double value) { return static_cast<Real>(value); });
    const auto trajectory = pendulum::simulate(typed_initial, static_cast<Real>(dt), steps,
                                               pendulum::binding_coefficients<Real>(model));
    const auto count = static_cast<py::ssize_t>(trajectory.size());
    py::array_t<double> times(count);
    py::array_t<Real> states({count, py::ssize_t{4}});
    auto* time_data = times.mutable_data();
    auto* state_data = states.mutable_data();

    for (py::ssize_t i = 0; i < count; ++i) {
        time_data[i] = static_cast<double>(i) * dt;
        const auto& state = trajectory[static_cast<std::size_t>(i)];
        std::copy(state.begin(), state.end(), state_data + 4 * i);
    }

    if (include_flip)
        return py::make_tuple(times, states, pendulum::first_flip_sample(trajectory));
    return py::make_tuple(times, states);
}

py::tuple simulate_with_precision(const pendulum::State<double>& initial, double dt, int steps,
                                  std::string_view precision, bool include_flip,
                                  const std::optional<pendulum::ModelParameters>& model)
{
    if (precision == "float32")
        return simulate_arrays<float>(initial, dt, steps, include_flip, model);
    if (precision == "float64")
        return simulate_arrays<double>(initial, dt, steps, include_flip, model);
    throw std::invalid_argument("Precision must be float32 or float64");
}

} // namespace

PYBIND11_MODULE(_core, module)
{
    pendulum::bind_map_progress<CpuMap<double>>(module, "MapProgress");
    pendulum::bind_map_progress<CpuMap<float>>(module, "MapProgress32");
    module.def(
        "_simulate_with_flip",
        [](const pendulum::State<double>& initial, double dt, int steps, std::string_view precision,
           const std::optional<pendulum::ModelParameters>& model) {
            return simulate_with_precision(initial, dt, steps, precision, true, model);
        },
        py::arg("initial"), py::arg("dt"), py::arg("steps"), py::kw_only(),
        py::arg("precision") = "float64", py::arg("model") = py::none());

    module.def(
        "simulate",
        [](const pendulum::State<double>& initial, double dt, int steps, std::string_view precision,
           const std::optional<pendulum::ModelParameters>& model) {
            return simulate_with_precision(initial, dt, steps, precision, false, model);
        },
        py::arg("initial"), py::arg("dt"), py::arg("steps"), py::kw_only(),
        py::arg("precision") = "float64", py::arg("model") = py::none(),
        R"doc(
Simulate a single double pendulum from the given initial state.

Parameters
----------
initial : sequence of four real numbers
    Initial values in the order theta1, theta2, omega1, omega2.
    Both angles are in radians from the downward vertical and both
    angular velocities are in radians per second.
dt : float
    Finite positive integration step in seconds.
steps : int
    Non-negative number of RK4 steps to take.
precision : {"float64", "float32"}, optional
    Arithmetic and state array precision. Defaults to float64.
model : pair of dp_vislab.Rod, optional
    Rod properties for the two arms. Defaults to the point-mass model.

Returns
-------
times : numpy.ndarray
    Float64 array of shape (steps + 1,). The first time is zero.
states : numpy.ndarray
    Array of shape (steps + 1, 4) in the selected precision, with columns in the same order
    as initial. Row zero contains the supplied initial state.

Raises
------
ValueError
    If a component of initial is non-finite, dt is non-finite or
    non-positive, steps is negative, or the precision or model is invalid.
TypeError
    If the arguments cannot be converted to the required types or if
    initial does not contain four values.
)doc");
}
