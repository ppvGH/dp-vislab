"""Physical parameters for the two rods of a double pendulum."""

from typing import NamedTuple


class Rod(NamedTuple):
    """Length in metres, masses in kg, and point-mass position from 0 to 1."""

    length: float = 1.0
    rod_mass: float = 0.0
    point_mass: float = 1.0
    position: float = 1.0


type PendulumModel = tuple[Rod, Rod]

POINT_MASSES: PendulumModel = (Rod(), Rod())
UNIFORM_RODS: PendulumModel = (Rod(rod_mass=1, point_mass=0), Rod(rod_mass=1, point_mass=0))


def model_metadata(model: PendulumModel) -> list[dict[str, float]]:
    """Encode both rods using the JSON fields shared with the web viewer."""
    first, second = model
    return [
        {"l": float(length), "mu": float(rod_mass), "m": float(point_mass), "p": float(position)}
        for length, rod_mass, point_mass, position in (first, second)
    ]


def model_from_metadata(metadata: dict) -> PendulumModel:
    """Load a map model, using point masses for maps saved before models were recorded."""
    model = metadata.get("model")
    if model is None:
        return POINT_MASSES
    first, second = model
    return (
        Rod(first["l"], first["mu"], first["m"], first["p"]),
        Rod(second["l"], second["mu"], second["m"], second["p"]),
    )
