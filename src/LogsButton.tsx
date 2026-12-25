import { invoke } from "@tauri-apps/api/core";

/** Issue #71: opens the folder of the log. It needs nothing from its place: the settings of issue #70 can hold it. */
export function LogsButton({ onSaid }: { onSaid: (text: string) => void }) {
  function show() {
    invoke("show_logs").then(
      () => onSaid("Showing the logs in the file explorer"),
      (error) => onSaid(`Could not show the logs: ${error}`),
    );
  }
  return (
    <button className="button button-secondary titlebar-button" title="Open the logs folder" onClick={show}>
      Logs
    </button>
  );
}
