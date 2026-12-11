#include "pendulum/simulation.hpp"

#include <algorithm>
#include <cstdlib>
#include <iostream>

template <typename Real>
bool equilibrium_stays_at_rest()
{
    // Given both arms pointing down with zero angular velocity,
    // when the simulation advances, every state should remain at rest.
    const pendulum::State<Real> rest{};
    const auto trajectory = pendulum::simulate(rest, static_cast<Real>(0.001), 100);
    return !trajectory.empty()
        && std::all_of(trajectory.begin(), trajectory.end(),
                       [&rest](const auto& state) { return state == rest; });
}

int main()
{
    const bool float_ok = equilibrium_stays_at_rest<float>();
    const bool double_ok = equilibrium_stays_at_rest<double>();

    if (!float_ok || !double_ok) {
        std::cerr << "Equilibrium check failed for float or double\n";
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}