// Issue #73: the sections of the side panel, which fold, and the widths of the panes around the history and of its graph.
import { type KeyboardEvent, type PointerEvent, type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { Icon } from "./icons";
import type { MenuItem } from "./menus";

const Chevron = ({ open }: { open: boolean }) => <Icon name={open ? "expand_more" : "chevron_right"} size={14} />;

/** Its title folds it and says how many it holds; `action`, if any, adds one. */
export function Section({ id, className, label, count, folded = false, action, always, children }: {
  id?: string;
  className?: string;
  label: string;
  /** Nothing until it is known. */
  count?: number;
  /** How it starts. */
  folded?: boolean;
  action?: MenuItem & { id?: string; title?: string };
  /** Shows also when it is folded: what runs, what failed, the dialogs. */
  always?: ReactNode;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(!folded);
  return (
    <section id={id} className={["reference-group", className].filter(Boolean).join(" ")} aria-label={label}>
      <header className="reference-heading">
        <h2>
          <button className="reference-title" type="button" aria-expanded={open} onClick={() => setOpen(!open)}>
            <Chevron open={open} />
            <span className="reference-label">{label}</span> <span className="status-count">{count}</span>
          </button>
        </h2>
        {action && (
          <button
            id={action.id}
            className="reference-add"
            type="button"
            title={typeof action.blocked === "string" ? action.blocked : action.title ?? action.label}
            disabled={!!action.blocked}
            onClick={(event) => action.run(event.currentTarget)}
          >
            <Icon name="add" size={16} />
            <span className="visually-hidden">{action.label}</span>
          </button>
        )}
      </header>
      {always}
      {open && children}
    </section>
  );
}

export type Widths = { left: number; right: number; graph: number };
const WIDTHS_KEY = "gitmiro.paneWidths";
const FIRST: Widths = { left: 240, right: 330, graph: 80 };
const LEAST: Widths = { left: 150, right: 150, graph: 60 };
const LABELS = { left: "Width of the side panel", right: "Width of the changes panel", graph: "Width of the graph" };
/** A pane leaves room to the history, however small the window is. shell.css has the same limit. */
const most = () => Math.round(window.innerWidth * 0.4);

function readWidths(): Widths {
  const widths = { ...FIRST };
  try {
    const kept = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}");
    for (const side of ["left", "right", "graph"] as const) if (kept[side] >= LEAST[side]) widths[side] = Number(kept[side]);
  } catch {
    // As at the first start.
  }
  return widths;
}

/** The same in every tab: the page of a tab reads them again when it shows. */
export function usePaneWidths(tabShown: boolean) {
  const [widths, setWidths] = useState(readWidths);
  useLayoutEffect(() => { if (tabShown) setWidths(readWidths()); }, [tabShown]);
  return [widths, setWidths] as const;
}

/** The edge of a pane, which the mouse drags and the arrows move. It is a child of what has the widths in its style. */
export function PaneEdge({ side, widths, setWidths }: { side: keyof Widths; widths: Widths; setWidths: (widths: Widths) => void }) {
  const limited = (width: number) => Math.round(Math.max(LEAST[side], Math.min(width, most())));
  /** The width that the pointer gives, and how far from the edge it was pressed. */
  const dragRef = useRef({ width: 0, gap: 0 });

  function keep(width: number) {
    const next = { ...widths, [side]: limited(width) };
    setWidths(next);
    try {
      localStorage.setItem(WIDTHS_KEY, JSON.stringify(next));
    } catch {
      // Only forgotten at the next start.
    }
  }

  function widthAt({ clientX, currentTarget }: PointerEvent) {
    const { left, right } = currentTarget.parentElement!.getBoundingClientRect();
    return side === "right" ? right - clientX : clientX - left;
  }

  function handleKey(event: KeyboardEvent) {
    const width = limited(widths[side]);
    const step = side === "right" ? -16 : 16;
    const next = { ArrowLeft: width - step, ArrowRight: width + step, Home: LEAST[side], End: most() }[event.key];
    if (next === undefined) return;
    event.preventDefault();
    keep(next);
  }

  return (
    <div
      className={`pane-edge pane-edge-${side}`}
      role="separator"
      aria-orientation="vertical"
      aria-label={LABELS[side]}
      aria-valuenow={limited(widths[side])}
      aria-valuemin={LEAST[side]}
      aria-valuemax={most()}
      tabIndex={0}
      onKeyDown={handleKey}
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        const width = limited(widths[side]);
        dragRef.current = { width, gap: width - widthAt(event) };
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        dragRef.current.width = limited(widthAt(event) + dragRef.current.gap);
        // The page is only drawn again once it is over.
        event.currentTarget.parentElement!.style.setProperty(`--${side}`, `${dragRef.current.width}px`);
      }}
      onLostPointerCapture={() => {
        const { width } = dragRef.current;
        if (width !== limited(widths[side])) keep(width);
      }}
    />
  );
}
