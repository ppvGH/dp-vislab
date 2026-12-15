#pragma once

#include <array>
#include <cmath>
#include <cstddef>
#include <stdexcept>
#include <type_traits>
#include <vector>

#if defined(__CUDACC__)
#define DP_VISLAB_HOST_DEVICE __host__ __device__
#else
#define DP_VISLAB_HOST_DEVICE
#endif

namespace pendulum {

template <typename Real>
using State = std::array<Real, 4>;  // theta1, theta2, omega1, omega2

namespace internal {

// Both CPU and CUDA pass a four-component state in the public component order.
template <typename Real, typename StepState>
DP_VISLAB_HOST_DEVICE StepState derivative(const StepState& state)
{
#if defined(__CUDA_ARCH__)
    using ::cos;
    using ::sin;
#else
    using std::cos;
    using std::sin;
#endif
    const Real theta1 = state[0];
    const Real theta2 = state[1];
    const Real omega1 = state[2];
    const Real omega2 = state[3];
    const auto g = static_cast<Real>(9.81);
    const auto delta = theta1 - theta2;
#if defined(__CUDA_ARCH__)
    Real sin_delta, cos_delta;
    if constexpr (std::is_same_v<Real, float>)
        ::sincosf(delta, &sin_delta, &cos_delta);
    else
        ::sincos(delta, &sin_delta, &cos_delta);
#else
    const auto cos_delta = cos(delta);
    const auto sin_delta = sin(delta);
#endif
    const auto rhs1 = -Real{2} * g * sin(theta1) - omega2 * omega2 * sin_delta;
    const auto rhs2 = -g * sin(theta2) + omega1 * omega1 * sin_delta;
    const auto alpha1 = (rhs1 - cos_delta * rhs2) / (Real{2} - cos_delta * cos_delta);
    const auto alpha2 = rhs2 - cos_delta * alpha1;
    return {omega1, omega2, alpha1, alpha2};
}

template <typename StepState, typename Real>
DP_VISLAB_HOST_DEVICE StepState offset(StepState state, const StepState& slope, Real scale)
{
    for (std::size_t i = 0; i < 4; ++i)
        state[i] += scale * slope[i];
    return state;
}

template <typename StepState, typename Real>
DP_VISLAB_HOST_DEVICE StepState rk4_step(StepState state, Real dt)
{
    const auto a = derivative<Real>(state);
    const auto b = derivative<Real>(offset(state, a, dt / Real{2}));
    const auto c = derivative<Real>(offset(state, b, dt / Real{2}));
    const auto d = derivative<Real>(offset(state, c, dt));

    for (std::size_t i = 0; i < 4; ++i)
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

#undef DP_VISLAB_HOST_DEVICE
