"""Compute maps of the time to the first full turn."""

from operator import index

import numpy as np

from ._core import simulate


def first_turn_map(size: int, dt: float, steps: int) -> dict:
    """Return axes and sampled first-turn times for a square grid at rest.

    The square covers [-pi, pi) in both initial angles, sampled at cell
    centers. Entry [j][i] uses theta1 at i and theta2 at j. A missing event
    within the simulated interval is represented by None.
    """
    size = index(size)
    if size < 1:
        raise ValueError("Grid size must be positive")

    angles = -np.pi + (np.arange(size) + 0.5) * (2 * np.pi / size)
    turn_times = []

    for theta2 in angles:
        row = []
        for theta1 in angles:
            times, states = simulate((theta1, theta2, 0.0, 0.0), dt, steps)
            if not np.isfinite(states).all():
                raise ValueError("Simulation produced a non-finite trajectory")

            displacement = np.abs(states[:, :2] - states[0, :2])
            hits = np.flatnonzero(np.any(displacement >= 2 * np.pi, axis=1))
            row.append(float(times[hits[0]]) if hits.size else None)
        turn_times.append(row)

    return {
        "event": "Either arm reaches a net angular displacement of 2 pi radians",
        "dt_s": dt,
        "steps": steps,
        "initial_angular_velocities_rad_per_s": [0.0, 0.0],
        "theta1_rad": angles.tolist(),
        "theta2_rad": angles.tolist(),
        "first_full_turn_s": turn_times,
    }