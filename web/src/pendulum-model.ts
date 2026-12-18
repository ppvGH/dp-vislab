export type Rod = Readonly<{ l: number; mu: number; m: number; p: number }>;
export type PendulumModel = readonly [Rod, Rod];
export type Coefficients = Readonly<{ a: number; b: number; c: number; g1: number; g2: number }>;

const pointMassRod: Rod = { l: 1, mu: 0, m: 1, p: 1 };
const uniformRod: Rod = { l: 1, mu: 1, m: 0, p: 1 };

export const POINT_MASSES: PendulumModel = [pointMassRod, pointMassRod];
export const UNIFORM_RODS: PendulumModel = [uniformRod, uniformRod];

export function modelCoefficients(model: PendulumModel): Coefficients {
  function moments({ l, mu, m, p }: Rod) {
    if (![l, mu, m, p].every(Number.isFinite) || l <= 0 || mu < 0 || m < 0 || p < 0 || p > 1) {
      throw new RangeError("Enter positive lengths, non-negative masses and positions from 0% to 100%.");
    }
    const r = p * l;
    return { M: mu + m, S: mu * l / 2 + m * r, J: mu * l * l / 3 + m * r * r };
  }

  const first = moments(model[0]);
  const second = moments(model[1]);
  const { l } = model[0];
  return {
    a: first.J + second.M * l * l,
    b: second.J,
    c: l * second.S,
    g1: 9.81 * (first.S + second.M * l),
    g2: 9.81 * second.S,
  };
}

export function checkedCoefficients(
  model: PendulumModel, precision: "float32" | "float64",
): Coefficients {
  const coefficients = modelCoefficients(model);
  const round = precision === "float32" ? Math.fround : (value: number) => value;
  const { a, b, c, g1, g2 } = coefficients;
  const diagonal = round(round(a) * round(b));
  const coupling = round(round(c) * round(c));
  if (![diagonal, coupling, round(g1), round(g2)].every(Number.isFinite)) {
    throw new RangeError("The model exceeds the numeric range for " + precision + ".");
  }
  // The determinant is smallest when the rods are aligned.
  const epsilon = precision === "float32" ? 2 ** -23 : Number.EPSILON;
  if (round(a) <= 0 || round(b) <= 0 || diagonal - coupling <= 2 * epsilon * diagonal) {
    throw new RangeError("The inertia matrix is degenerate or too close to singular in " + precision + ".");
  }
  return coefficients;
}

export function modelName(model: PendulumModel): "Point masses" | "Uniform rods" | "Custom" {
  const matches = (rod: Rod, preset: Rod) =>
    rod.l === preset.l && rod.mu === preset.mu && rod.m === preset.m && rod.p === preset.p;
  if (model.every(rod => matches(rod, pointMassRod))) return "Point masses";
  if (model.every(rod => matches(rod, uniformRod))) return "Uniform rods";
  return "Custom";
}

export function positionPercent(position: number): number {
  return Number((100 * position).toPrecision(15));
}
