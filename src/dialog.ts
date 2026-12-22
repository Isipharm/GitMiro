/** Opens a dialog when React mounts it. Stable, so React calls it only then. */
export function showModal(dialog: HTMLDialogElement | null) {
  dialog?.showModal();
}
