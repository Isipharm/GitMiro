// As in the original app, what is pressed answers at once: a wave goes through it from the pointer (issues #131 and #134). Not through
// the buttons of the window, which are as those of Windows.
import { isBlocked } from "./running";

export function startWaves() {
  document.addEventListener("pointerdown", ({ target, button, clientX, clientY }) => {
    const pressed = (target as Element).closest<HTMLElement>("button:not(.window-buttons > *), .ref-chip.row-tip, .commit-list > li");
    if (button || !pressed || isBlocked(pressed) || matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    const place = pressed.matches(".commit-target-button") ? pressed.closest("li") ?? pressed : pressed; // it covers its row
    if (getComputedStyle(place).backgroundImage !== "none") return; // the mark of the selected one
    const { left, top } = place.getBoundingClientRect();
    const backgroundImage = `radial-gradient(circle at ${clientX - left}px ${clientY - top}px, color-mix(in srgb, currentColor var(--wave-ink), transparent) var(--wave), transparent 0)`;
    place.animate([
      { "--wave": "0%", "--wave-ink": "20%", backgroundImage },
      { "--wave": "100%", offset: 0.65 },
      { "--wave": "100%", "--wave-ink": "0%", backgroundImage },
    ], { duration: 450, easing: "ease-out" });
  });
}
