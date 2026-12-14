"""Command-line tools for dp-vislab."""

import argparse
import json
from pathlib import Path
from tempfile import NamedTemporaryFile

from .maps import first_turn_map, iter_turn_frames, map_metadata
from .plotting import show_first_turn_map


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


def main() -> None:
    parser = argparse.ArgumentParser(prog="dp-vislab")
    commands = parser.add_subparsers(dest="command", required=True)

    map_command = commands.add_parser("map", help="Generate a first-flip map")
    map_command.add_argument("--size", type=int, default=96, help="Cells per axis")
    map_command.add_argument("--dt", type=float, default=0.01, help="Time step in seconds")
    map_command.add_argument("--steps", type=int, default=1000, help="Integration steps per cell")
    map_command.add_argument("--backend", choices=("cpu", "cuda"), default="cpu")
    map_command.add_argument(
        "--output", type=Path, default=Path("first-turn-map.json"), help="Output JSON file"
    )
    map_command.add_argument(
        "--show", action="store_true", help="Show the map while it is being generated"
    )
    args = parser.parse_args()

    try:
        if args.show:
            metadata = map_metadata(args.size, args.dt, args.steps)
            show_first_turn_map(
                metadata,
                frames=iter_turn_frames(metadata, args.backend),
                on_complete=lambda result: _write_map(result, args.output),
            )
        else:
            result = first_turn_map(args.size, args.dt, args.steps, backend=args.backend)
            _write_map(result, args.output)
    except (ValueError, RuntimeError, OSError) as exc:
        parser.error(str(exc))
