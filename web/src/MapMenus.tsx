import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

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
  onOpenLocal?: () => void;
  generating?: boolean;
  info: ReactNode;
};
type Menu = "select-map" | "animations" | "info";

export function MapMenus({ savedMaps, generatedMaps, onGenerate, onOpenLocal, generating, info }: Props) {
  const [open, setOpen] = useState<Menu | null>(null);
  const nav = useRef<HTMLElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const infoPanel = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const panel = infoPanel.current;
    if (open !== "info" || !panel) return;

    const gutter = 12;
    let offset = 0;
    const fitInfoPanel = () => {
      const { top, height } = panel.getBoundingClientRect();
      const anchor = top - offset;
      const bottomLimit = document.documentElement.clientHeight - height - gutter;
      offset = Math.max(gutter, Math.min(anchor, bottomLimit)) - anchor;
      panel.style.setProperty("--info-offset", `${offset}px`);
    };

    fitInfoPanel();
    const resize = new ResizeObserver(fitInfoPanel);
    resize.observe(panel);
    if (nav.current) resize.observe(nav.current);
    window.addEventListener("resize", fitInfoPanel);
    window.addEventListener("scroll", fitInfoPanel, { passive: true });
    return () => {
      resize.disconnect();
      window.removeEventListener("resize", fitInfoPanel);
      window.removeEventListener("scroll", fitInfoPanel);
      panel.style.removeProperty("--info-offset");
    };
  }, [open]);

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
      {onOpenLocal && <div className="map-source-options">
        <button type="button" onClick={() => choose(onOpenLocal)}>Open local map</button>
      </div>}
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
        return <button type="button" key={id} className="map-menu-toggle map-menu-action" aria-haspopup="dialog" disabled={generating}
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
          ref={id === "info" ? infoPanel : undefined} tabIndex={id === "info" ? 0 : undefined}
          aria-labelledby={`map-menu-${id}`} hidden={open !== id}>
          {item.content}
        </div>
      </div>;
    })}
  </nav>;
}
