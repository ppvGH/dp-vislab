#include "pendulum/first_turn.hpp"

#include <algorithm>
#include <cstdlib>
#include <iostream>
#include <limits>
#include <string_view>
#include <utility>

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

    // Leaving the initial upright position toward smaller angles is not a flip.
    // The arm must cross the next upright boundary, at -pi.
    const int descending_flip = first_flip_sample<double>({
        Sample{pi}, Sample{pi - 0.1}, Sample{-pi}, Sample{-pi - 0.1},
    });
    const double invalid_angle = std::numeric_limits<double>::quiet_NaN();
    return first_flip_sample<double>({Sample{pi - 0.1}, Sample{pi}, Sample{pi + 0.1}}) == 2
        && first_flip_sample<double>({Sample{-pi + 0.1}, Sample{-pi - 0.1}}) == 1
        && first_flip_sample<double>({Sample{pi - 0.1}, Sample{pi}, Sample{pi - 0.1}}) == no_turn
        && first_flip_sample<double>({Sample{pi}, Sample{pi + 0.1}}) == no_turn
        && descending_flip == 3
        && first_flip_sample<double>({}) == no_turn
        && first_flip_sample<double>({Sample{pi - 0.1}, Sample{invalid_angle}, Sample{pi + 0.1}}) == no_turn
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

bool parameterized_models()
{
    using pendulum::Coefficients;
    using pendulum::Rod;
    using pendulum::State;
    using pendulum::model_coefficients;
    const auto close = [](double a, double b) { return std::abs(a - b) < 1e-12; };
    const State<double> initial{1.1, -0.5, 0.8, -1.6};
    const auto points = model_coefficients(Rod<double>{}, Rod<double>{});
    if (pendulum::simulate(initial, 0.01, 1000) != pendulum::simulate(initial, 0.01, 1000, points))
        return false;

    const Rod<double> uniform{1, 1, 0, 1};
    const auto rods = model_coefficients(uniform, uniform);
    if (!close(rods.a, 4.0 / 3) || !close(rods.b, 1.0 / 3) || !close(rods.c, 0.5)
        || !close(rods.g1, 14.715) || !close(rods.g2, 4.905))
        return false;

    const auto custom = model_coefficients(Rod<double>{1.5, 0.25, 1.2, 0.5}, Rod<double>{0.75, 0.5, 0.8, 1});
    if (!close(custom.a, 3.7875) || !close(custom.b, 0.54375) || !close(custom.c, 1.18125)
        || !close(custom.g1, 9.81 * 3.0375) || !close(custom.g2, 9.81 * 0.7875))
        return false;

    const auto energy = [](const State<double>& state, const Coefficients<double>& model) {
        const auto [t1, t2, w1, w2] = state;
        return (model.a * w1 * w1 + model.b * w2 * w2) / 2
            + model.c * w1 * w2 * std::cos(t1 - t2) - model.g1 * std::cos(t1) - model.g2 * std::cos(t2);
    };
    for (const auto& model : {rods, custom}) {
        const auto trajectory = pendulum::simulate(initial, 0.001, 1000, model);
        const auto original_energy = energy(initial, model);
        if (!std::all_of(trajectory.begin(), trajectory.end(), [&](const auto& state) {
            return std::abs(energy(state, model) - original_energy) < 1e-7;
        }))
            return false;
        if (trajectory.back() == pendulum::simulate(initial, 0.001, 1000, points).back())
            return false;
    }

    // When the second rod contributes no inertia around its pivot, B is zero.
    // Even with B > 0, a single moving point mass leaves aligned rods singular.
    for (const auto& [first, second] : {
        std::pair{Rod<double>{}, Rod<double>{1, 0, 1, 0}},
        std::pair{Rod<double>{1.5, 0, 2, 0}, Rod<double>{0.75, 0, 1, 0.5}},
    }) {
        try {
            model_coefficients(first, second);
            return false;
        } catch (const std::invalid_argument&) {
        }
    }
    return true;
}

int main(int argc, char* argv[])
{
    if (argc > 1 && std::string_view(argv[1]) == "models") {
        if (parameterized_models())
            return EXIT_SUCCESS;
        std::cerr << "Parameterized model coefficients, energy, or inertia validation failed\n";
        return EXIT_FAILURE;
    }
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
