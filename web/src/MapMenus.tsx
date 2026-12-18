import { useEffect, useRef, useState, type ReactNode } from "react";

type Props = { settings: ReactNode; info: ReactNode };
type Menu = "settings" | "animations" | "info";

export function MapMenus({ settings, info }: Props) {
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

  const items = [
    { id: "settings", label: "Settings", content: settings },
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
