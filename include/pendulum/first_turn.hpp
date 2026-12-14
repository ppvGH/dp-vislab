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

struct MapState {
    double values[4];

    DP_VISLAB_TURN_HD double& operator[](std::size_t i) { return values[i]; }
    DP_VISLAB_TURN_HD double operator[](std::size_t i) const { return values[i]; }
};

struct Turn {
    double start;
    int direction = 0;

    DP_VISLAB_TURN_HD bool update(double previous, double angle)
    {
        const double change = angle - previous;
        if (change == 0.0)
            return false;

        const int next_direction = change > 0.0 ? 1 : -1;
        if (direction != 0 && next_direction != direction)
            start = previous;
        direction = next_direction;
        const double rotation = angle - start;
        return rotation >= 2.0 * pi || rotation <= -2.0 * pi;
    }
};

struct MapCell {
    MapState state;
    Turn first;
    Turn second;
    int sample = no_turn;

    DP_VISLAB_TURN_HD static MapCell at(int row, int column, double spacing)
    {
        const double theta1 = -pi + (static_cast<double>(column) + 0.5) * spacing;
        const double theta2 = -pi + (static_cast<double>(row) + 0.5) * spacing;
        return {MapState{{theta1, theta2, 0.0, 0.0}}, Turn{theta1}, Turn{theta2}};
    }

    DP_VISLAB_TURN_HD void advance(int from, int to, double dt)
    {
#if defined(__CUDA_ARCH__)
        using ::isfinite;
#else
        using std::isfinite;
#endif
        for (int step = from; step < to; ++step) {
            const MapState previous = state;
            state = internal::rk4_step(previous, dt);
            if (!isfinite(state[0]) || !isfinite(state[1])
                || !isfinite(state[2]) || !isfinite(state[3])) {
                sample = nonfinite_trajectory;
                return;
            }

            // Continue checking that the trajectory stays finite after a turn.
            if (sample == no_turn
                && (first.update(previous[0], state[0]) || second.update(previous[1], state[1])))
                sample = step + 1;
        }
    }
};

} // namespace pendulum

#undef DP_VISLAB_TURN_HD
