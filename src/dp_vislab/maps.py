"""Compute maps of the time to the first flip."""

from collections.abc import Iterator
from operator import index

import numpy as np

from ._core import MapProgress


def map_metadata(size: int, dt: float, steps: int) -> dict:
    """Describe the square grid and its integration settings."""
    size = index(size)
    dt = float(dt)
    steps = index(steps)
    if size < 1:
        raise ValueError("Grid size must be positive")
    if not np.isfinite(dt) or dt <= 0 or steps < 0:
        raise ValueError("dt must be finite and positive, and steps must be nonnegative")

    angles = -np.pi + (np.arange(size) + 0.5) * (2 * np.pi / size)
    return {
        "event": "Either arm completes a flip of 2 pi radians without reversing",
        "dt_s": dt,
        "steps": steps,
        "initial_angular_velocities_rad_per_s": [0.0, 0.0],
        "theta1_rad": angles.tolist(),
        "theta2_rad": angles.tolist(),
    }


def _map_backend(backend: str):
    if backend == "cpu":
        return MapProgress
    if backend != "cuda":
        raise ValueError(f"Unknown backend {backend!r}")
    try:
        from ._cuda import MapProgress as CudaMapProgress
    except ImportError as exc:
        raise RuntimeError(
            "CUDA backend unavailable. Install dp-vislab with DP_VISLAB_ENABLE_CUDA=ON."
        ) from exc
    return CudaMapProgress


def map_turn_times(samples: np.ndarray, dt: float) -> list[list[float | None]]:
    """Convert sample indices from the native code into JSON-compatible times."""
    return [
        [sample * dt if sample >= 0 else None for sample in row]
        for row in samples.tolist()
    ]


def iter_turn_frames(metadata: dict, backend: str = "cpu") -> Iterator[tuple[int, np.ndarray]]:
    """Advance the whole grid together and yield first-flip samples seen so far."""
    size = len(metadata["theta1_rad"])
    steps = metadata["steps"]
    progress = _map_backend(backend)(size, 0, size, metadata["dt_s"])
    steps_per_frame = max(1, (steps + 39) // 40)

    for start in range(0, max(1, steps), steps_per_frame):
        end = min(steps, start + steps_per_frame)
        yield end, progress.advance(end - start)


def first_turn_map(size: int, dt: float, steps: int, *, backend: str = "cpu") -> dict:
    """Compute a complete map in row batches to limit memory use during export."""
    result = map_metadata(size, dt, steps)
    native_map = _map_backend(backend)
    rows = []
    for first in range(0, size, 16):
        progress = native_map(size, first, min(16, size - first), result["dt_s"])
        rows.extend(map_turn_times(progress.advance(result["steps"]), result["dt_s"]))
    result["first_full_turn_s"] = rows
    return result
