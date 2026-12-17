import type { ReactNode } from "react";

export type DegreeRange = readonly [number, number];
export type AngleExtent = { theta1: DegreeRange; theta2: DegreeRange };

function ticks([min, max]: DegreeRange) {
  const target = (max - min) / 4;
  const scale = 10 ** Math.floor(Math.log10(target));
  const step = [15, 20, 25, 30, 45, 60, 90, 120, 180].find((degrees) => target >= 15 && degrees >= target)
    ?? scale * ([1, 2, 5, 10].find((multiple) => multiple * scale >= target) ?? 10);
  const digits = Math.max(0, -Math.floor(Math.log10(step)));
  const first = Math.ceil(min / step - 1e-8);
  const last = Math.floor(max / step + 1e-8);
  return Array.from({ length: last - first + 1 }, (_, index) => {
    const value = (first + index) * step;
    const position = Math.max(0, Math.min(100, 100 * (value - min) / (max - min)));
    return { position: position + "%", label: value.toFixed(digits) + "°" };
  });
}

export function AngleAxes({ extent, children }: { extent: AngleExtent; children: ReactNode }) {
  return <div className="angle-plot">
    <div className="angle-axis angle-y" aria-hidden="true">
      <span className="angle-y-title">θ₂</span>
      {ticks(extent.theta2).map(({ label, position }) =>
        <span key={position} className="angle-tick" style={{ bottom: position }}>{label}</span>)}
    </div>
    <div className="angle-surface">{children}</div>
    <div className="angle-axis angle-x" aria-hidden="true">
      {ticks(extent.theta1).map(({ label, position }) =>
        <span key={position} className="angle-tick" style={{ left: position }}>{label}</span>)}
      <span className="angle-x-title">θ₁</span>
    </div>
  </div>;
}
