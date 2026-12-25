// A list whose items the user drags to put them in another order.

/** The items, with the one at `from` moved to `to`. */
export function moved<T>(items: T[], from: number, to: number): T[] {
  const others = items.filter((_, index) => index !== from);
  return [...others.slice(0, to), items[from], ...others.slice(to)];
}

/** Where the item at `from` goes when the pointer has it: after those whose middle is before the pointer. */
export function placeOf(list: Element, from: number, pointer: { clientX: number; clientY: number }, sideways = false): number {
  return [...list.children].filter((item, index) => {
    const { left, right, top, bottom } = item.getBoundingClientRect();
    return index !== from && (sideways ? (left + right) / 2 < pointer.clientX : (top + bottom) / 2 < pointer.clientY);
  }).length;
}
