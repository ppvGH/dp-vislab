"""Compute maps of the time to the first full turn."""

from operator import index

import numpy as np

from ._core import simulate

def _first_full_turn_sample(angles: np.ndarray) -> int | None:
    """Return the first sample where either arm turns 2 pi without reversing."""
    earliest = angles.shape[0]

    for arm in angles.T:
        increments = np.diff(arm)
        moving = np.flatnonzero(increments)
        directions = np.sign(increments[moving])
        reversals = moving[1:][directions[1:] != directions[:-1]]

        # The turning-point sample still belongs to the previous run.
        starts = np.zeros(arm.size, dtype=np.intp)
        starts[reversals + 1] = reversals
        np.maximum.accumulate(starts, out=starts)

        hits = np.flatnonzero(np.abs(arm - arm[starts]) >= 2 * np.pi)
        if hits.size:
            earliest = min(earliest, int(hits[0]))

    return earliest if earliest < angles.shape[0] else None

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

            sample = _first_full_turn_sample(states[:, :2])
            row.append(float(times[sample]) if sample is not None else None)
        turn_times.append(row)

    return {
        "event": "Either arm completes a full turn of 2 pi radians without reversing",
        "dt_s": dt,
        "steps": steps,
        "initial_angular_velocities_rad_per_s": [0.0, 0.0],
        "theta1_rad": angles.tolist(),
        "theta2_rad": angles.tolist(),
        "first_full_turn_s": turn_times,
    }