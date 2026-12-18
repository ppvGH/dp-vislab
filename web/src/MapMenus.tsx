import { useEffect, useRef, useState, type ReactNode } from "react";

type Props = {
  onSavedMap: () => void;
  savedAvailable: boolean;
  onLastGeneratedMap?: () => void;
  onGenerate: () => void;
  info: ReactNode;
};
type Menu = "select-map" | "animations" | "info";

export function MapMenus({ onSavedMap, savedAvailable, onLastGeneratedMap, onGenerate, info }: Props) {
  const [open, setOpen] = useState<Menu | null>(null);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;

    function dismissOutside(event: PointerEvent) {
      if (event.target instanceof Node && !nav.current?.contains(event.target)) setOpen(null);
    }

    function dismissOnEscape(event: KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      event.preventDefault();
      setOpen(null);
      trigger.current?.focus();
    }

    document.addEventListener("pointerdown", dismissOutside);
    document.addEventListener("keydown", dismissOnEscape);
    return () => {
      document.removeEventListener("pointerdown", dismissOutside);
      document.removeEventListener("keydown", dismissOnEscape);
    };
  }, [open]);

  function choose(action?: () => void) {
    if (!action) return;
    setOpen(null);
    trigger.current?.focus();
    action();
  }

  const items = [
    { id: "select-map", label: "Select map", content: <div className="map-source-options">
      <button type="button" disabled={!savedAvailable} onClick={() => choose(onSavedMap)}>Use saved map (8K, Δt 0.01 s)</button>
      <button type="button" disabled={!onLastGeneratedMap}
        onClick={() => choose(onLastGeneratedMap)}>Use last generated map</button>
      <button type="button" aria-haspopup="dialog" onClick={() => choose(onGenerate)}>Generate</button>
    </div> },
    { id: "animations", label: "Animations", content: <div className="animation-navigation">
      <a href="#single" onClick={() => setOpen(null)}>Single pendulum animation</a>
      <a href="#multiple" onClick={() => setOpen(null)}>Multiple pendulums animation</a>
    </div> },
    { id: "info", label: "Info", content: info },
  ] as const;

  return <nav ref={nav} className="map-menus" aria-label="Map menus">
    {items.map(({ id, label, content }) => (
      <div className="map-menu" key={id}>
        <button type="button" className="map-menu-toggle" id={`map-menu-${id}`}
          aria-expanded={open === id} aria-controls={`map-panel-${id}`}
          onClick={(event) => {
            trigger.current = event.currentTarget;
            setOpen(open === id ? null : id);
          }}>
          {label}
        </button>
        <div className="map-menu-panel" id={`map-panel-${id}`} role="region"
          aria-labelledby={`map-menu-${id}`} hidden={open !== id}>
          {content}
        </div>
      </div>
    ))}
  </nav>;
}
