#include "map_bindings.hpp"

#include <algorithm>
#include <cstddef>
#include <pybind11/numpy.h>
#include <pybind11/stl.h>

namespace py = pybind11;

namespace {

class CpuMap {
public:
    CpuMap(int size, int first_row, int rows, double dt) : dt_(dt)
    {
        const double spacing = 2.0 * pendulum::pi / size;
        cells_.reserve(static_cast<std::size_t>(size) * rows);
        for (int row = first_row; row < first_row + rows; ++row)
            for (int column = 0; column < size; ++column)
                cells_.push_back(pendulum::MapCell::at(row, column, spacing));
    }

    void advance(int from, int to, int* output)
    {
        for (auto& cell : cells_) {
            cell.advance(from, to, dt_);
            *output++ = cell.sample;
        }
    }

private:
    std::vector<pendulum::MapCell> cells_;
    double dt_;
};

} // namespace

PYBIND11_MODULE(_core, module)
{
    pendulum::bind_map_progress<CpuMap>(module);

    module.def(
        "simulate",
        [](const pendulum::State<double>& initial, double dt, int steps) {
            const auto trajectory = pendulum::simulate(initial, dt, steps);
            const auto count = static_cast<py::ssize_t>(trajectory.size());
            py::array_t<double> times(count);
            py::array_t<double> states({count, py::ssize_t{4}});
            auto* time_data = times.mutable_data();
            auto* state_data = states.mutable_data();

            for (py::ssize_t i = 0; i < count; ++i) {
                time_data[i] = static_cast<double>(i) * dt;
                const auto& state = trajectory[static_cast<std::size_t>(i)];
                std::copy(state.begin(), state.end(), state_data + 4 * i);
            }
            return py::make_tuple(times, states);
        },
        py::arg("initial"), py::arg("dt"), py::arg("steps"),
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

Returns
-------
times : numpy.ndarray
    Float64 array of shape (steps + 1,). The first time is zero.
states : numpy.ndarray
    Float64 array of shape (steps + 1, 4), with columns in the same order
    as initial. Row zero contains the supplied initial state.

Raises
------
ValueError
    If a component of initial is non-finite, dt is non-finite or
    non-positive, or steps is negative.
TypeError
    If the arguments cannot be converted to the required types or if
    initial does not contain four values.
)doc");
}