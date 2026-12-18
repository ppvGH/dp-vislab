#pragma once

#include "pendulum/simulation.hpp"

#if defined(__CUDACC__)
#define DP_VISLAB_TURN_HD __host__ __device__
#else
#define DP_VISLAB_TURN_HD
#endif

namespace pendulum {

inline constexpr int no_turn = -1;
inline constexpr int nonfinite_trajectory = -2;
inline constexpr double pi = 3.14159265358979323846;

template <typename Real>
struct MapState {
    Real values[4];

    DP_VISLAB_TURN_HD Real& operator[](std::size_t i) { return values[i]; }
    DP_VISLAB_TURN_HD Real operator[](std::size_t i) const { return values[i]; }
};

template <typename Real>
DP_VISLAB_TURN_HD bool outside_upright_bounds(Real angle, Real lower, Real upper)
{
    return angle < lower || angle > upper;
}

namespace internal {

template <typename Real>
class UprightInterval {
public:
    explicit UprightInterval(Real initial)
        : lower_(initial), upper_(initial)
    {
        const Real wrapped = std::remainder(initial, Real{2} * upright);
        if (std::abs(wrapped) != upright) {
            const Real center = initial - wrapped;
            lower_ = center - upright;
            upper_ = center + upright;
        }
    }

    bool crossed(Real angle)
    {
        // If playback starts upright, use the side it first moves into.
        if (lower_ == upper_) {
            if (angle > upper_)
                upper_ += Real{2} * upright;
            else if (angle < lower_)
                lower_ -= Real{2} * upright;
        }
        return outside_upright_bounds(angle, lower_, upper_);
    }

private:
    static constexpr Real upright = static_cast<Real>(pi);
    Real lower_;
    Real upper_;
};

} // namespace internal

template <typename Real>
int first_flip_sample(const std::vector<State<Real>>& trajectory)
{
    if (trajectory.empty())
        return no_turn;

    const auto& initial = trajectory.front();
    internal::UprightInterval<Real> first(initial[0]);
    internal::UprightInterval<Real> second(initial[1]);
    for (std::size_t sample = 1; sample < trajectory.size(); ++sample) {
        const auto& state = trajectory[sample];
        if (!std::isfinite(state[0]) || !std::isfinite(state[1]))
            return no_turn;
        if (first.crossed(state[0]) || second.crossed(state[1]))
            return static_cast<int>(sample);
    }
    return no_turn;
}

template <typename Real>
struct FlipMapCell {
    static constexpr Real upright = static_cast<Real>(pi);

    MapState<Real> state;
    int sample = no_turn;

    DP_VISLAB_TURN_HD static FlipMapCell at(int row, int column, Real spacing)
    {
        const Real theta1 = -upright + (static_cast<Real>(column) + Real{0.5}) * spacing;
        const Real theta2 = -upright + (static_cast<Real>(row) + Real{0.5}) * spacing;
        return {MapState<Real>{{theta1, theta2, Real{0}, Real{0}}}};
    }

    DP_VISLAB_TURN_HD void advance(int from, int to, Real dt, const Coefficients<Real>& model = {})
    {
        if (sample != no_turn)
            return;

#if defined(__CUDA_ARCH__)
        using ::isfinite;
#else
        using std::isfinite;
#endif
        for (int step = from; step < to; ++step) {
            state = internal::rk4_step(state, dt, model);
            if (!isfinite(state[0]) || !isfinite(state[1])
                || !isfinite(state[2]) || !isfinite(state[3])) {
                sample = nonfinite_trajectory;
                return;
            }

            if (outside_upright_bounds(state[0], -upright, upright)
                || outside_upright_bounds(state[1], -upright, upright)) {
                sample = step + 1;
                return;
            }
        }
    }
};

using MapCell = FlipMapCell<double>;

} // namespace pendulum

#undef DP_VISLAB_TURN_HD
