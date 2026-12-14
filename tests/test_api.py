"""Contract and numerical checks for the installed Python package."""

import unittest

import numpy as np

from dp_vislab import simulate

from dp_vislab.maps import first_turn_map


class SimulateTests(unittest.TestCase):
    def test_times_match_the_requested_step(self):
        """A fixed-step integration returns the expected time grid."""
        times, _ = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=100)
        np.testing.assert_allclose(times, np.arange(101) * 0.001, rtol=0, atol=1e-14)

    def test_states_have_one_row_per_sample(self):
        """The result has one four-component state for each sample."""
        _, states = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=100)
        self.assertEqual(states.shape, (101, 4))

    def test_arrays_use_double_precision(self):
        """The Python API returns Float64 arrays for time and state."""
        times, states = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=1)
        self.assertEqual(times.dtype, np.dtype("float64"))
        self.assertEqual(states.dtype, np.dtype("float64"))

    def test_first_row_preserves_the_initial_state(self):
        """The initial sample preserves the values and the column order."""
        initial = [0.2, -0.1, 0.3, -0.4]
        _, states = simulate(initial, dt=0.001, steps=5)
        np.testing.assert_array_equal(states[0], initial)

    def test_zero_steps_returns_only_the_initial_sample(self):
        """With zero steps, the only sample is the initial one at t = 0."""
        initial = [0.2, -0.1, 0.3, -0.4]
        times, states = simulate(initial, dt=0.001, steps=0)
        np.testing.assert_array_equal(times, [0.0])
        np.testing.assert_array_equal(states, [initial])

    def test_rejects_invalid_time_step(self):
        """The integration step must be positive and finite."""
        for dt in (0.0, -0.001, float("inf"), float("nan")):
            with self.subTest(dt=dt):
                with self.assertRaises(ValueError):
                    simulate([0.0] * 4, dt=dt, steps=1)

    def test_rejects_negative_step_count(self):
        """A negative step count is rejected by the public API."""
        with self.assertRaises(ValueError):
            simulate([0.0] * 4, dt=0.001, steps=-1)

    def test_rejects_nonfinite_initial_state(self):
        """A nonfinite state component is rejected before integration."""
        with self.assertRaises(ValueError):
            simulate([float("nan"), 0.0, 0.0, 0.0], dt=0.001, steps=1)

    def test_rejects_an_initial_state_of_the_wrong_size(self):
        """The binding requires exactly four state components."""
        with self.assertRaises(TypeError):
            simulate([0.0] * 3, dt=0.001, steps=1)

    def test_displaced_first_arm_starts_swinging_toward_vertical(self):
        """A small positive displacement produces motion toward equilibrium."""
        _, states = simulate([0.2, 0.0, 0.0, 0.0], dt=0.001, steps=100)
        self.assertLess(states[-1, 0], states[0, 0])

    def test_energy_drift_stays_small_over_a_short_trajectory(self):
        """The frictionless model approximately conserves energy over 2 s."""
        _, states = simulate([0.4, 0.1, 0.0, 0.0], dt=0.001, steps=2000)
        theta1, theta2, omega1, omega2 = states.T
        kinetic = omega1**2 + 0.5 * omega2**2 + omega1 * omega2 * np.cos(theta1 - theta2)
        potential = -9.81 * (2 * np.cos(theta1) + np.cos(theta2))
        energy = kinetic + potential
        self.assertLess(float(np.max(np.abs(energy - energy[0]))), 1e-8)

class FirstTurnMapTests(unittest.TestCase):
    def test_detects_the_first_full_turn_after_a_reversal(self):
        """Catch missed or late flips after a reversal on either arm."""
        dt = 0.01
        result = first_turn_map(size=96, dt=dt, steps=1000)
        turn_times = result["first_full_turn_s"]

        for row, column, expected in ((14, 63, 5.99), (88, 94, 3.86)):
            with self.subTest(row=row, column=column):
                actual = turn_times[row][column]
                self.assertIsNotNone(actual, "An arm completes a flip within 10 seconds")
                self.assertAlmostEqual(actual, expected, delta=dt)