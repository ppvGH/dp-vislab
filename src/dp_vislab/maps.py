"""Compute maps of the time to the first flip."""

from collections.abc import Iterator
from operator import index

import numpy as np

from . import _core
from .models import POINT_MASSES, PendulumModel, model_from_metadata, model_metadata


FLIP_CRITERION = "upright-crossing"
PRECISIONS = ("float64", "float32")
DEFAULT_PRECISION = "float64"
MAX_STEPS = np.iinfo(np.int32).max


def map_metadata(
    size: int, dt: float, steps: int, *, precision: str = DEFAULT_PRECISION,
    model: PendulumModel = POINT_MASSES,
) -> dict:
    """Describe the square grid and its integration settings."""
    size = index(size)
    dt = float(dt)
    steps = index(steps)
    if size < 1:
        raise ValueError("Grid size must be positive")
    if not np.isfinite(dt) or dt <= 0:
        raise ValueError("dt must be finite and positive")
    if not 0 <= steps <= MAX_STEPS:
        raise ValueError(f"Steps must be between 0 and {MAX_STEPS}")
    if precision not in PRECISIONS:
        raise ValueError("Precision must be float64 or float32")

    real = np.float32 if precision == "float32" else np.float64
    pi = real(np.pi)
    spacing = real(2) * pi / real(size)
    angles = -pi + (np.arange(size, dtype=real) + real(0.5)) * spacing
    return {
        "flip_criterion": FLIP_CRITERION,
        "event": "Either arm crosses the upward vertical",
        "dt_s": dt,
        "precision": precision,
        "model": model_metadata(model),
        "steps": steps,
        "initial_angular_velocities_rad_per_s": [0.0, 0.0],
        "theta1_rad": angles.tolist(),
        "theta2_rad": angles.tolist(),
    }


def _map_backend(backend: str, precision: str):
    if precision not in PRECISIONS:
        raise ValueError("Precision must be float64 or float32")
    if backend == "cpu":
        native = _core
    elif backend == "cuda":
        try:
            from . import _cuda as native
        except ImportError as exc:
            raise RuntimeError(
                "CUDA backend unavailable. Install dp-vislab with DP_VISLAB_ENABLE_CUDA=ON."
            ) from exc
    else:
        raise ValueError(f"Unknown backend {backend!r}")
    return native.MapProgress32 if precision == "float32" else native.MapProgress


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
    precision = metadata.get("precision", DEFAULT_PRECISION)
    progress = _map_backend(backend, precision)(
        size, 0, size, metadata["dt_s"], model=model_from_metadata(metadata),
    )
    batch_steps = max(1, 16_000_000 // size**2)
    steps_per_frame = max(1, (steps + 39) // 40)

    for start in range(0, max(1, steps), steps_per_frame):
        end = min(steps, start + steps_per_frame)
        samples = (
            progress.advance_batched(end - start, batch_steps) if backend == "cuda"
            else progress.advance(end - start)
        )
        yield end, samples


def iter_row_samples(metadata: dict, backend: str = "cpu") -> Iterator[tuple[int, np.ndarray]]:
    """Compute full rows in bounded batches for JSON or tile export."""
    size = len(metadata["theta1_rad"])
    steps = metadata["steps"]
    native_map = _map_backend(backend, metadata.get("precision", DEFAULT_PRECISION))
    model = model_from_metadata(metadata)
    rows_per_batch = 64 if backend == "cuda" else 16
    for first in range(0, size, rows_per_batch):
        rows = min(rows_per_batch, size - first)
        progress = native_map(size, first, rows, metadata["dt_s"], model=model)
        if backend == "cuda":
            batch_steps = max(1, 16_000_000 // (rows * size))
            samples = progress.advance_batched(steps, batch_steps)
        else:
            samples = progress.advance(steps)
        yield first, samples


def first_turn_map(
    size: int, dt: float, steps: int, *, backend: str = "cpu",
    precision: str = DEFAULT_PRECISION, model: PendulumModel = POINT_MASSES, on_progress=None,
) -> dict:
    """Compute a complete map in row batches to limit memory use during export."""
    result = map_metadata(size, dt, steps, precision=precision, model=model)
    rows = []
    for first, samples in iter_row_samples(result, backend):
        rows.extend(map_turn_times(samples, result["dt_s"]))
        if on_progress is not None:
            on_progress(first + len(samples), size)
    result["first_flip_s"] = rows
    return result
