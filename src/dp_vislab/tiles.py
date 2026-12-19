"""Export sampled first-flip maps as a pyramid of compressed tiles."""

import gzip
import json
import mmap
from pathlib import Path
from tempfile import TemporaryDirectory, TemporaryFile

import numpy as np

from .maps import DEFAULT_PRECISION, FLIP_CRITERION, iter_row_samples, map_metadata
from .models import POINT_MASSES, PendulumModel


TILE_SIZE = 256


def export_tiles(
    size: int, dt: float, steps: int, backend: str, output: Path, on_progress,
    *, precision: str = DEFAULT_PRECISION, model: PendulumModel = POINT_MASSES,
) -> None:
    """Write unsigned sample indices, with zero for cells without a flip."""
    if size < TILE_SIZE or size & (size - 1):
        raise ValueError(f"Tiled export requires a power-of-two size of at least {TILE_SIZE}")

    if output.exists():
        raise FileExistsError(f"Tile directory already exists: {output}")

    metadata = map_metadata(size, dt, steps, precision=precision, model=model)
    sample_dtype = np.dtype("<u2" if steps <= np.iinfo(np.uint16).max else "<u4")

    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".flip-tiles-", dir=output.parent) as temp:
        staging = Path(temp) / "tiles"
        staging.mkdir()
        with TemporaryFile(dir=temp) as raw_samples:
            for first, rows in iter_row_samples(metadata, backend):
                raw_samples.write(np.maximum(rows, 0).astype(sample_dtype, copy=False).tobytes())
                on_progress(first + len(rows), size)
            raw_samples.flush()

            # Keep the full grid on disk and compress one tile at a time.
            with mmap.mmap(raw_samples.fileno(), 0, access=mmap.ACCESS_READ) as storage:
                samples = np.ndarray((size, size), dtype=sample_dtype, buffer=storage)
                view = None
                try:
                    level = TILE_SIZE
                    while level <= size:
                        stride = size // level
                        view = samples[stride // 2 :: stride, stride // 2 :: stride]
                        folder = staging / str(level)
                        folder.mkdir()
                        for row in range(level // TILE_SIZE):
                            for col in range(level // TILE_SIZE):
                                y, x = row * TILE_SIZE, col * TILE_SIZE
                                data = view[y : y + TILE_SIZE, x : x + TILE_SIZE].tobytes()
                                (folder / f"{row}-{col}.bin.gz").write_bytes(
                                    gzip.compress(data, compresslevel=4, mtime=0),
                                )
                        level *= 2
                finally:
                    del view, samples

        manifest = {
            "version": 3, "flip_criterion": FLIP_CRITERION, "size": size,
            "tile_size": TILE_SIZE, "dt_s": metadata["dt_s"], "steps": metadata["steps"],
            "precision": precision, "sample_bytes": sample_dtype.itemsize,
            "model": metadata["model"],
        }
        (staging / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")
        staging.rename(output)
