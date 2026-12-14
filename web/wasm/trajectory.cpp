#include <emscripten/bind.h>
#include <vector>

#include "pendulum/simulation.hpp"

namespace {

emscripten::val simulate_trajectory(
    double theta1, double theta2, double omega1, double omega2, double dt, int steps)
{
    const auto trajectory = pendulum::simulate(
        pendulum::State<double>{theta1, theta2, omega1, omega2}, dt, steps);

    std::vector<double> samples;
    samples.reserve(4 * trajectory.size());
    for (const auto& state : trajectory)
        samples.insert(samples.end(), state.begin(), state.end());

    // Copy the values before the C++ storage is destroyed.
    const auto view = emscripten::val(
        emscripten::typed_memory_view(samples.size(), samples.data()));
    return emscripten::val::global("Float64Array").new_(view);
}

} // namespace

EMSCRIPTEN_BINDINGS(dp_vislab)
{
    emscripten::function("simulateTrajectory", &simulate_trajectory);
}