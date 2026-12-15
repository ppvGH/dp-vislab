"""Command-line tools for dp-vislab."""

import argparse
import json
from math import isfinite
from pathlib import Path
import sys
from tempfile import NamedTemporaryFile
from time import monotonic

from .maps import DEFAULT_PRECISION, PRECISIONS, first_turn_map, iter_turn_frames, map_metadata
from .plotting import show_first_turn_map
from .tiles import export_tiles


def _write_map(result: dict, path: Path) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    stream = NamedTemporaryFile(mode="w", encoding="utf-8", dir=path.parent, delete=False)
    temporary = Path(stream.name)
    try:
        with stream:
            json.dump(result, stream, allow_nan=False)
            stream.write("\n")
        temporary.replace(path)
    finally:
        temporary.unlink(missing_ok=True)
    print(path)


def _report_progress(backend: str):
    started = monotonic()
    updated = started

    def report(done: int, total: int) -> None:
        nonlocal updated
        now = monotonic()
        if done < total and now - updated < 1:
            return
        remaining = max(0, round((now - started) * (total - done) / done))
        minutes, seconds = divmod(remaining, 60)
        status = f"{backend.upper()}  {done / total:.0%}"
        status += f"  ETA {minutes:d}m {seconds:02d}s" if done < total else "  Calculation complete"
        print(f"\r{status:<64}", end="\n" if done == total else "", file=sys.stderr, flush=True)
        updated = now

    return report


def main() -> None:
    parser = argparse.ArgumentParser(prog="dp-vislab")
    commands = parser.add_subparsers(dest="command", required=True)

    map_command = commands.add_parser("map", help="Generate a first-flip map")
    map_command.add_argument("--size", type=int, default=96, help="Cells per axis")
    map_command.add_argument(
        "--dt", type=float, default=0.01, help="Time step in seconds (e.g. 0.1, 0.01, 0.001)"
    )
    map_command.add_argument(
        "--precision", choices=PRECISIONS, default=DEFAULT_PRECISION,
        help="Floating-point precision on CPU or CUDA (default: float64)",
    )
    horizon = map_command.add_mutually_exclusive_group()
    horizon.add_argument("--steps", type=int, help="Integration steps per cell (default: 1000)")
    horizon.add_argument("--seconds", type=float, help="Simulated time rounded to the closest step")
    map_command.add_argument("--backend", choices=("cpu", "cuda"), default="cpu")
    output = map_command.add_mutually_exclusive_group()
    output.add_argument("--output", type=Path, default=Path("first-turn-map.json"), help="Output JSON file")
    output.add_argument("--tiles", type=Path, help="Export compressed map tiles to a new directory")
    map_command.add_argument(
        "--show", action="store_true", help="Show the map while it is being generated"
    )
    args = parser.parse_args()

    try:
        steps = args.steps if args.steps is not None else 1000
        if args.seconds is not None:
            if not isfinite(args.seconds) or args.seconds <= 0 or not isfinite(args.dt) or args.dt <= 0:
                raise ValueError("Duration and time step must be finite and positive")
            steps = round(args.seconds / args.dt)
        if args.tiles is not None:
            if args.show:
                raise ValueError("--show expects JSON output. Use the web viewer to open tiles.")
            export_tiles(
                args.size, args.dt, steps, args.backend, args.tiles, _report_progress(args.backend),
                precision=args.precision,
            )
            print(args.tiles)
        elif args.show:
            metadata = map_metadata(args.size, args.dt, steps, precision=args.precision)
            show_first_turn_map(
                metadata,
                frames=iter_turn_frames(metadata, args.backend),
                on_complete=lambda result: _write_map(result, args.output),
            )
        else:
            result = first_turn_map(
                args.size, args.dt, steps, backend=args.backend, precision=args.precision,
                on_progress=_report_progress(args.backend),
            )
            _write_map(result, args.output)
    except (ValueError, RuntimeError, OSError, OverflowError) as exc:
        parser.error(str(exc))
