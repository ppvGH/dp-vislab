#include "pendulum/simulation.hpp"

#include <algorithm>
#include <cstddef>
#include <pybind11/numpy.h>
#include <pybind11/stl.h>

namespace py = pybind11;

PYBIND11_MODULE(_core, module)
{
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