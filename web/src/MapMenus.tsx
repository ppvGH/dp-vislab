import { useEffect, useRef, useState, type ReactNode } from "react";

type MapOption = {
  id: string | number;
  title: string;
  details: string;
  active: boolean;
  select?: () => void;
};

type Props = {
  savedMaps: MapOption[];
  generatedMaps: MapOption[];
  onGenerate: () => void;
  info: ReactNode;
};
type Menu = "select-map" | "animations" | "info";

export function MapMenus({ savedMaps, generatedMaps, onGenerate, info }: Props) {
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
    { id: "select-map", label: "Select map", content: <>
      {[
        { id: "saved-maps", title: "Saved maps", maps: savedMaps },
        { id: "generated-maps", title: "Generated maps", maps: generatedMaps },
      ].map(({ id, title, maps }) => <section key={id} id={id} className="map-source-options" aria-labelledby={id + "-title"}>
        <h2 id={id + "-title"}>{title}</h2>
        {maps.map(option => <button key={option.id} type="button" disabled={!option.select}
          aria-current={option.active || undefined} onClick={() => choose(option.select)}>
          <strong>{option.title}</strong>
          <span>{option.details}</span>
        </button>)}
        {maps.length === 0 && <p>No maps generated yet.</p>}
      </section>)}
    </> },
    { id: "generate", label: "Generate new map" },
    { id: "animations", label: "Animations", content: <div className="animation-navigation">
      <a href="#single" onClick={() => setOpen(null)}>Single pendulum animation</a>
      <a href="#multiple" onClick={() => setOpen(null)}>Multiple pendulums animation</a>
    </div> },
    { id: "info", label: "Info", content: info },
  ] as const;

  return <nav ref={nav} className="map-menus" aria-label="Map menus">
    {items.map(item => {
      const { id, label } = item;
      if (id === "generate") {
        return <button type="button" key={id} className="map-menu-toggle map-menu-action" aria-haspopup="dialog"
          onClick={(event) => {
            trigger.current = event.currentTarget;
            choose(onGenerate);
          }}>{label}</button>;
      }
      return <div className="map-menu" key={id}>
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
          {item.content}
        </div>
      </div>;
    })}
  </nav>;
}
