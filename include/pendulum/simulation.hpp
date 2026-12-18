#pragma once

#include <array>
#include <cmath>
#include <cstddef>
#include <limits>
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

template <typename Real>
struct Rod {
    Real length = Real{1};
    Real rod_mass = Real{0};
    Real point_mass = Real{1};
    Real position = Real{1};  // Fraction of the length from the local pivot.
};

template <typename Real>
struct Coefficients {
    // Default to the unit-length, unit endpoint-mass model.
    Real a = Real{2};
    Real b = Real{1};
    Real c = Real{1};
    Real g1 = Real{2} * static_cast<Real>(9.81);
    Real g2 = static_cast<Real>(9.81);
};

template <typename Real>
void validate_coefficients(const Coefficients<Real>& model)
{
    const Real diagonal = model.a * model.b;
    const Real coupling = model.c * model.c;
    if (!std::isfinite(diagonal) || !std::isfinite(coupling)
        || !std::isfinite(model.g1) || !std::isfinite(model.g2))
        throw std::invalid_argument("Model coefficients exceed the numeric range");
    // The determinant is smallest when the rods are aligned.
    if (model.a <= Real{0} || model.b <= Real{0}
        || diagonal - coupling <= Real{2} * std::numeric_limits<Real>::epsilon() * diagonal)
        throw std::invalid_argument("The inertia matrix is degenerate or too close to singular");
}

template <typename Real>
Coefficients<Real> model_coefficients(const Rod<Real>& first, const Rod<Real>& second)
{
    struct Moments { Real mass, first_moment, inertia; };
    const auto moments = [](const Rod<Real>& rod) {
        if (!std::isfinite(rod.length) || rod.length <= Real{0}
            || !std::isfinite(rod.rod_mass) || rod.rod_mass < Real{0}
            || !std::isfinite(rod.point_mass) || rod.point_mass < Real{0}
            || !std::isfinite(rod.position) || rod.position < Real{0} || rod.position > Real{1})
            throw std::invalid_argument("Invalid rod length, mass, or point mass position");
        const Real r = rod.position * rod.length;
        const Real mass = rod.rod_mass + rod.point_mass;
        const Real moment = rod.rod_mass * rod.length / Real{2} + rod.point_mass * r;
        const Real inertia = rod.rod_mass * rod.length * rod.length / Real{3} + rod.point_mass * r * r;
        return Moments{mass, moment, inertia};
    };
    const auto rod1 = moments(first);
    const auto [m2, s2, j2] = moments(second);
    const Real l1 = first.length;
    const auto g = static_cast<Real>(9.81);
    const Coefficients<Real> model{
        rod1.inertia + m2 * l1 * l1, j2, l1 * s2, g * (rod1.first_moment + m2 * l1), g * s2,
    };
    validate_coefficients(model);
    return model;
}

namespace internal {

// Both CPU and CUDA pass a four-component state in the public component order.
template <typename Real, typename StepState>
DP_VISLAB_HOST_DEVICE StepState derivative(const StepState& state, const Coefficients<Real>& model)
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
    const auto coupling = model.c * cos_delta;
    const auto rhs1 = -model.g1 * sin(theta1) - model.c * (omega2 * omega2) * sin_delta;
    const auto rhs2 = -model.g2 * sin(theta2) + model.c * (omega1 * omega1) * sin_delta;
    const auto alpha1 = (model.b * rhs1 - coupling * rhs2)
        / (model.a * model.b - coupling * coupling);
    const auto alpha2 = (rhs2 - coupling * alpha1) / model.b;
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
DP_VISLAB_HOST_DEVICE StepState rk4_step(StepState state, Real dt, const Coefficients<Real>& model)
{
    const auto a = derivative<Real>(state, model);
    const auto b = derivative<Real>(offset(state, a, dt / Real{2}), model);
    const auto c = derivative<Real>(offset(state, b, dt / Real{2}), model);
    const auto d = derivative<Real>(offset(state, c, dt), model);

    for (std::size_t i = 0; i < 4; ++i)
        state[i] += (dt / Real{6}) * (a[i] + Real{2} * b[i] + Real{2} * c[i] + d[i]);
    return state;
}

} // namespace internal

// Integrate with fixed-step RK4. The default uses unit lengths and unit endpoint masses.
// Angles are in radians from the downward vertical, velocities are in rad/s,
// and dt is in seconds. Return steps + 1 states, starting at t = 0.
// Throw std::invalid_argument if the initial state is nonfinite, dt is
// nonfinite or nonpositive, or steps is negative.
template <typename Real>
std::vector<State<Real>> simulate(
    State<Real> state, Real dt, int steps, const Coefficients<Real>& model = {})
{
    if (!std::isfinite(dt) || dt <= Real{0} || steps < 0)
        throw std::invalid_argument("dt must be finite and positive, and steps must be nonnegative");

    for (const auto value : state)
        if (!std::isfinite(value))
            throw std::invalid_argument("initial state must be finite");
    validate_coefficients(model);

    std::vector<State<Real>> trajectory(static_cast<std::size_t>(steps) + 1);
    trajectory[0] = state;
    for (std::size_t i = 1; i < trajectory.size(); ++i)
        trajectory[i] = internal::rk4_step(trajectory[i - 1], dt, model);
    return trajectory;
}

} // namespace pendulum

#undef DP_VISLAB_HOST_DEVICE
