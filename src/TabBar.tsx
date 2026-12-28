// Issue #68: the tabs of the window, and what holds the page of each.
import { Component, type KeyboardEvent, type PointerEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { placeOf } from "./drag";
import { Icon } from "./icons";
import { type Tabs, nameOf } from "./tabs";

/** A press that moves less than that is a click. */
const DRAG_START = 5;

/** The user goes from tab to tab with the keyboard: the page that shows leaves the focus there. */
export const inTabBar = () => !!document.activeElement?.closest("[role=tablist]");

/** The tabs of the window, in its title bar. `onClose` ends once the tab is closed, or stays. */
export function TabBar({ tabs: { list, selected }, onSelect, onClose, onMove, onNew }: {
  tabs: Tabs;
  onSelect: (id: number) => void;
  onClose: (id: number) => Promise<void>;
  onMove: (from: number, to: number) => void;
  onNew: () => void;
}) {
  const barRef = useRef<HTMLDivElement>(null);
  const pressedRef = useRef<{ id: number; x: number } | null>(null);
  const [dragged, setDragged] = useState<number | null>(null);
  const shownTab = () => barRef.current?.querySelector<HTMLElement>("[aria-selected=true]");

  useEffect(() => {
    const bar = barRef.current, tab = shownTab();
    if (!bar || !tab) return;
    if (bar.contains(document.activeElement)) tab.focus();
    // In sight from now on, with its cross: the font that comes changes the width of the tabs, the window or the scale that of
    // the bar.
    const place = tab.parentElement!;
    const observer = new ResizeObserver(() => place.scrollIntoView({ block: "nearest", inline: "nearest" }));
    observer.observe(bar);
    observer.observe(place);
    return () => observer.disconnect();
  }, [selected, list.length]);

  // The bar holds the pointer: React may move the tab, which would lose it.
  function drag(event: PointerEvent<HTMLDivElement>) {
    const bar = event.currentTarget;
    const pressed = pressedRef.current;
    if (!pressed || event.buttons !== 1) return void (pressedRef.current = null);
    if (dragged === null && Math.abs(event.clientX - pressed.x) < DRAG_START) return;
    const from = list.findIndex(({ id }) => id === pressed.id);
    if (from < 0) return;
    if (dragged === null) {
      bar.setPointerCapture(event.pointerId);
      setDragged(pressed.id);
      onSelect(pressed.id);
    }
    const to = placeOf(bar, from, event, true);
    if (to !== from) flushSync(() => onMove(from, to));
    bar.children[to].scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  function handleKey(event: KeyboardEvent, index: number) {
    const { id } = list[index];
    const to = { ArrowLeft: index - 1, ArrowRight: index + 1, Home: 0, End: list.length - 1 }[event.key];
    if (event.ctrlKey || event.metaKey || event.altKey || (to === undefined && event.key !== "Delete")) return;
    event.preventDefault();
    if (to === undefined) {
      // One tab for each press. The focus stays in the bar, on the tab that takes its place.
      if (!event.repeat) void onClose(id).then(() => shownTab()?.focus());
    } else if (!list[to]) return;
    else if (event.shiftKey) {
      flushSync(() => onMove(index, to));
      shownTab()?.focus(); // a tab that React moves loses it
    } else onSelect(list[to].id);
  }

  return (
    <div className="tabs">
      <div className="tab-bar" role="tablist" aria-label="Repositories" ref={barRef}
        onWheel={(event) => { event.currentTarget.scrollLeft += event.deltaY; }}
        onPointerMove={drag} onPointerUp={() => { pressedRef.current = null; }} onLostPointerCapture={() => setDragged(null)}>
        {list.map(({ id, path }, index) => (
          <div
            key={id}
            className={["tab", id === selected && "tab-selected", id === dragged && "tab-dragged"].filter(Boolean).join(" ")}
            onPointerDown={(event) => { if (event.button === 0) pressedRef.current = { id, x: event.clientX }; }}
            // The focus stays in the page, and the middle button, which closes a tab, does not start to scroll the bar.
            onMouseDown={(event) => event.preventDefault()}
            onAuxClick={(event) => { if (event.button === 1) void onClose(id); }}
          >
            <button
              id={`tab-${id}`}
              type="button"
              role="tab"
              aria-selected={id === selected}
              aria-controls={id === selected ? `tab-page-${id}` : undefined}
              aria-keyshortcuts="Delete"
              title={path ?? undefined}
              tabIndex={id === selected ? 0 : -1}
              onClick={() => onSelect(id)}
              onKeyDown={(event) => handleKey(event, index)}
            >
              {nameOf(path)}
            </button>
            {/* For the mouse: the keyboard has Delete. */}
            <button type="button" className="tab-close" aria-hidden="true" tabIndex={-1} title="Close the tab" onClick={() => void onClose(id)}><Icon name="close" size={14} /></button>
          </div>
        ))}
      </div>
      <button className="tab-new" type="button" aria-label="New tab" title="Open a repository" onMouseDown={(event) => event.preventDefault()} onClick={onNew}><Icon name="add" size={18} /></button>
    </div>
  );
}

/** A page that React fails to draw takes nothing else with it: the tabs, and the buttons of the window, stay. */
class PageBoundary extends Component<{ children: ReactNode }, { error?: unknown }> {
  state: { error?: unknown } = {};
  static getDerivedStateFromError = (error: unknown) => ({ error });

  render() {
    if (!("error" in this.state)) return this.props.children;
    return (
      <section className="welcome-panel">
        <h1>GitMiro cannot show this tab</h1>
        <p>Close it, then open the repository again.</p>
        <p className="error-message" role="alert">{String(this.state.error)}</p>
      </section>
    );
  }
}

/**
 * The page of a tab. Only the one that shows is in the document: each finds its own elements there, by their id. The others are
 * kept aside as they are, with what is typed, selected and unfolded.
 */
export function TabPage({ id, shown, children }: { id: number; shown: boolean; children: ReactNode }) {
  const [{ page, scrolled }] = useState(() => {
    const page = document.createElement("div"), scrolled = new Set<Element>();
    page.addEventListener("scroll", ({ target }) => scrolled.add(target as Element), true);
    return { page, scrolled };
  });
  const restoreRef = useRef(() => {});
  const show = useCallback((place: HTMLElement | null) => {
    place?.append(page);
    restoreRef.current();
    return () => {
      // Out of the document, an element loses the focus and how far it is scrolled.
      const focused = page.contains(document.activeElement) && document.activeElement as HTMLElement;
      // Only those that did scroll: to ask the elements of each commit lays out thousands of rows that are out of sight.
      const places = [...scrolled].filter((element) => page.contains(element))
        .map((element) => ({ element, top: element.scrollTop, left: element.scrollLeft }));
      scrolled.clear();
      restoreRef.current = () => {
        for (const { element, top, left } of places) {
          element.scrollTo({ top, left, behavior: "instant" });
          scrolled.add(element);
        }
        // Not when the user is in the tab bar.
        if (focused && document.activeElement === document.body) focused.focus({ preventScroll: true });
      };
      page.remove();
    };
  }, []);
  return (
    <>
      {/* Before what the page holds: an element that takes the focus, or a dialog that opens, must already be in the document. */}
      {shown && <div id={`tab-page-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} ref={show} />}
      {createPortal(<PageBoundary>{children}</PageBoundary>, page)}
    </>
  );
}
