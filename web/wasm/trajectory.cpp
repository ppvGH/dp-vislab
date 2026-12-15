#include <emscripten/bind.h>
#include <vector>

#include "pendulum/first_turn.hpp"

namespace {

template <typename Real>
emscripten::val simulate_trajectory(
    Real theta1, Real theta2, Real omega1, Real omega2, Real dt, int steps)
{
    const auto trajectory = pendulum::simulate(
        pendulum::State<Real>{theta1, theta2, omega1, omega2}, dt, steps);

    std::vector<Real> samples;
    samples.reserve(4 * trajectory.size());
    for (const auto& state : trajectory)
        samples.insert(samples.end(), state.begin(), state.end());

    // Copy the values before the C++ storage is destroyed.
    const auto view = emscripten::val(
        emscripten::typed_memory_view(samples.size(), samples.data()));
    const int first_flip = pendulum::first_flip_sample(trajectory);
    auto result = emscripten::val::object();
    const char* array_type = sizeof(Real) == sizeof(float) ? "Float32Array" : "Float64Array";
    result.set("samples", emscripten::val::global(array_type).new_(view));
    result.set("firstFlipSample", first_flip == pendulum::no_turn ? 0 : first_flip);
    return result;
}

} // namespace

EMSCRIPTEN_BINDINGS(dp_vislab)
{
    emscripten::function("simulateTrajectory", &simulate_trajectory<double>);
    emscripten::function("simulateTrajectory32", &simulate_trajectory<float>);
}
