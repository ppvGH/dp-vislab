#pragma once

#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <vector>

namespace pendulum {

template <typename Real>
using State = std::array<Real, 4>;  // theta1, theta2, omega1, omega2

namespace internal {

// Return the time derivative of the state in the same component order.
// The first two entries are angular velocities and the last two are
// angular accelerations obtained from the coupled equations of motion.
template <typename Real>
State<Real> derivative(const State<Real>& state)
{
    const auto [theta1, theta2, omega1, omega2] = state;
    const auto g = static_cast<Real>(9.81);
    const auto delta = theta1 - theta2;
    const auto cos_delta = std::cos(delta);
    const auto sin_delta = std::sin(delta);
    const auto rhs1 = -Real{2} * g * std::sin(theta1) - omega2 * omega2 * sin_delta;
    const auto rhs2 = -g * std::sin(theta2) + omega1 * omega1 * sin_delta;
    const auto alpha1 = (rhs1 - cos_delta * rhs2) / (Real{2} - cos_delta * cos_delta);
    const auto alpha2 = rhs2 - cos_delta * alpha1;
    return {omega1, omega2, alpha1, alpha2};
}

// Construct a trial state for an RK4 stage by applying the slope
// over an interval of scale seconds.
template <typename Real>
State<Real> offset(State<Real> state, const State<Real>& slope, Real scale)
{
    for (std::size_t i = 0; i < state.size(); ++i)
        state[i] += scale * slope[i];
    return state;
}

// Advance the state by dt seconds by combining four derivative
// evaluations within the step.
template <typename Real>
State<Real> rk4_step(State<Real> state, Real dt)
{
    const auto a = derivative(state);
    const auto b = derivative(offset(state, a, dt / Real{2}));
    const auto c = derivative(offset(state, b, dt / Real{2}));
    const auto d = derivative(offset(state, c, dt));

    for (std::size_t i = 0; i < state.size(); ++i)
        state[i] += (dt / Real{6}) * (a[i] + Real{2} * b[i] + Real{2} * c[i] + d[i]);
    return state;
}

} // namespace internal

// Integrate with fixed-step RK4 for unit lengths and unit endpoint masses.
// Angles are in radians from the downward vertical, velocities are in rad/s,
// and dt is in seconds. Return steps + 1 states, starting at t = 0.
// Throw std::invalid_argument if the initial state is nonfinite, dt is
// nonfinite or nonpositive, or steps is negative.
template <typename Real>
std::vector<State<Real>> simulate(State<Real> state, Real dt, int steps)
{
    if (!std::isfinite(dt) || dt <= Real{0} || steps < 0)
        throw std::invalid_argument("dt must be finite and positive, and steps must be nonnegative");

    for (const auto value : state)
        if (!std::isfinite(value))
            throw std::invalid_argument("initial state must be finite");

    std::vector<State<Real>> trajectory(static_cast<std::size_t>(steps) + 1);
    trajectory[0] = state;
    for (std::size_t i = 1; i < trajectory.size(); ++i)
        trajectory[i] = internal::rk4_step(trajectory[i - 1], dt);
    return trajectory;
}

} // namespace pendulum