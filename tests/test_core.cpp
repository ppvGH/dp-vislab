#include "pendulum/first_turn.hpp"

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <string_view>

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

bool upright_crossing_cases()
{
    using pendulum::first_flip_sample;
    using pendulum::no_turn;
    using pendulum::pi;
    using Sample = pendulum::State<double>;

    return first_flip_sample<double>({Sample{pi - 0.1}, Sample{pi}, Sample{pi + 0.1}}) == 2
        && first_flip_sample<double>({Sample{-pi + 0.1}, Sample{-pi - 0.1}}) == 1
        && first_flip_sample<double>({Sample{pi - 0.1}, Sample{pi}, Sample{pi - 0.1}}) == no_turn
        && first_flip_sample<double>({Sample{pi}, Sample{pi + 0.1}}) == no_turn
        && first_flip_sample<double>({Sample{3.0 * pi - 0.1}, Sample{3.0 * pi + 0.1}}) == 1;
}

bool map_stops_at_first_flip()
{
    constexpr double dt = 0.01;
    constexpr int steps = 1000;
    auto cell = pendulum::MapCell::at(88, 94, 2.0 * pendulum::pi / 96.0);
    const pendulum::State<double> initial{cell.state[0], cell.state[1], 0.0, 0.0};
    const auto full = pendulum::simulate(initial, dt, steps);
    const int first_flip = pendulum::first_flip_sample(full);
    if (first_flip != 31)
        return false;

    auto at_flip = cell;
    at_flip.advance(0, first_flip, dt);
    const auto matches_flip = [&] {
        return cell.sample == first_flip
            && std::equal(cell.state.values, cell.state.values + 4, at_flip.state.values);
    };
    cell.advance(0, steps, dt);
    if (!matches_flip())
        return false;

    cell.advance(steps, steps + 1, dt);
    return matches_flip();
}

int main(int argc, char* argv[])
{
    if (argc > 1 && std::string_view(argv[1]) == "first-flip") {
        if (upright_crossing_cases() && map_stops_at_first_flip())
            return EXIT_SUCCESS;
        std::cerr << "Upright crossing detection or early stopping failed\n";
        return EXIT_FAILURE;
    }

    const bool float_ok = equilibrium_stays_at_rest<float>();
    const bool double_ok = equilibrium_stays_at_rest<double>();

    if (!float_ok || !double_ok) {
        std::cerr << "Equilibrium check failed for float or double\n";
        return EXIT_FAILURE;
    }
    return EXIT_SUCCESS;
}
