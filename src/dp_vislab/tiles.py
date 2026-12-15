"""Export sampled first-flip maps as a pyramid of compressed tiles."""

import gzip
import json
from pathlib import Path
from tempfile import TemporaryDirectory

import numpy as np

from .maps import DEFAULT_PRECISION, FLIP_CRITERION, iter_row_samples, map_metadata


TILE_SIZE = 256


def export_tiles(
    size: int, dt: float, steps: int, backend: str, output: Path, on_progress,
    *, precision: str = DEFAULT_PRECISION,
) -> None:
    """Write unsigned sample indices, with zero for cells without a flip."""
    if size < TILE_SIZE or size & (size - 1):
        raise ValueError(f"Tiled export requires a power-of-two size of at least {TILE_SIZE}")

    if output.exists():
        raise FileExistsError(f"Tile directory already exists: {output}")

    metadata = map_metadata(size, dt, steps, precision=precision)
    sample_dtype = "<u2" if steps <= np.iinfo(np.uint16).max else "<u4"
    samples = np.empty((size, size), dtype=sample_dtype)
    for first, rows in iter_row_samples(metadata, backend):
        samples[first : first + len(rows)] = np.maximum(rows, 0)
        on_progress(first + len(rows), size)

    output.parent.mkdir(parents=True, exist_ok=True)
    with TemporaryDirectory(prefix=".flip-tiles-", dir=output.parent) as temp:
        staging = Path(temp) / "tiles"
        staging.mkdir()
        level = TILE_SIZE
        while level <= size:
            stride = size // level
            view = samples[stride // 2 :: stride, stride // 2 :: stride]
            folder = staging / str(level)
            folder.mkdir()
            for row in range(level // TILE_SIZE):
                for col in range(level // TILE_SIZE):
                    y, x = row * TILE_SIZE, col * TILE_SIZE
                    tile = view[y : y + TILE_SIZE, x : x + TILE_SIZE]
                    data = gzip.compress(tile.tobytes(), compresslevel=4, mtime=0)
                    (folder / f"{row}-{col}.bin.gz").write_bytes(data)
            level *= 2

        manifest = {
            "version": 3, "flip_criterion": FLIP_CRITERION, "size": size,
            "tile_size": TILE_SIZE, "dt_s": dt, "steps": steps,
            "precision": precision, "sample_bytes": samples.itemsize,
        }
        (staging / "manifest.json").write_text(json.dumps(manifest) + "\n", encoding="utf-8")
        staging.rename(output)
