/** Opens a dialog when React mounts it. Stable, so React calls it only then. */
export function showModal(dialog: HTMLDialogElement | null) {
  dialog?.showModal();
}

/** The same for a confirmation, with the focus on Cancel: React does not render autoFocus as an attribute, and showModal()
 * would pick the first element that takes the focus. */
export function showOnCancel(dialog: HTMLDialogElement | null) {
  showModal(dialog);
  dialog?.querySelector<HTMLElement>("[data-cancel]")?.focus();
}

/** Opens a dialog on what is marked `data-first`, if anything is. Closed by hand when React removes it: the browser then gives
 * the focus back to where it was. */
export function showAndGiveBack(dialog: HTMLDialogElement) {
  dialog.showModal();
  dialog.querySelector<HTMLElement>("[data-first]")?.focus();
  return () => dialog.close();
}
