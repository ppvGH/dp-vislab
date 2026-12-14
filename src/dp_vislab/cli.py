"""Command-line tools for dp-vislab."""

import argparse
import json
from pathlib import Path

from .maps import first_turn_map
from .plotting import show_first_turn_map


def main() -> None:
    parser = argparse.ArgumentParser(prog="dp-vislab")
    commands = parser.add_subparsers(dest="command", required=True)

    map_command = commands.add_parser("map", help="Generate a CPU first-turn map")
    map_command.add_argument("--size", type=int, default=96, help="Cells per axis")
    map_command.add_argument("--dt", type=float, default=0.01, help="Time step in seconds")
    map_command.add_argument("--steps", type=int, default=1000, help="Integration steps per cell")
    map_command.add_argument(
        "--output", type=Path, default=Path("first-turn-map.json"), help="Output JSON file"
    )
    map_command.add_argument(
        "--show", action="store_true", help="Open the map in a desktop window"
    )
    args = parser.parse_args()

    try:
        result = first_turn_map(args.size, args.dt, args.steps)
        payload = json.dumps(result, allow_nan=False)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(payload + "\n", encoding="utf-8")
    except (ValueError, OSError) as exc:
        parser.error(str(exc))

    print(args.output)
    if args.show:
        show_first_turn_map(result)