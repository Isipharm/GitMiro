// Issue #72: the version of GitMiro, and a newer one as soon as there is one.
import { getVersion } from "@tauri-apps/api/app";
import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { showAndGiveBack } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { Icon } from "./icons";
import { type Release, changesText } from "./updates";

const CHECK_EVERY = 5 * 60_000;
const findNewer = () => invoke<string | null>("check_version");

/** One for the window: it looks for a newer version from the start, then every five minutes. */
export function Updates() {
  const [running, setRunning] = useState("");
  const [newer, setNewer] = useState<string | null>(null);
  const [shown, setShown] = useState<string | null>(null);
  const [answer, setAnswer] = useState({ text: "", why: "" });
  const checking = answer.text === "Checking…";

  useEffect(() => {
    void getVersion().then(setRunning);
    // Offline, it says nothing: the next check may find it.
    const look = () => void findNewer().then(setNewer, () => {});
    look();
    const timer = setInterval(look, CHECK_EVERY);
    return () => clearInterval(timer);
  }, []);

  async function check() {
    if (checking) return;
    setAnswer({ text: "Checking…", why: "" });
    try {
      const found = await findNewer();
      setNewer(found);
      if (!document.querySelector("dialog[open]")) setShown(found); // else the button offers it
      setAnswer({ text: found ? "" : "Up to date", why: "" });
    } catch (error) {
      setAnswer({ text: "Check failed", why: String(error) });
    }
  }

  return (
    <div className="updates">
      <span className="updates-version">v{running}</span>
      <span role="status" title={answer.why}>{newer ? "" : answer.text}</span>
      {newer ? (
        <button className="button button-primary" type="button" onClick={() => setShown(newer)}>Update {newer} available</button>
      ) : (
        <button className="updates-check" type="button" aria-label="Check for updates" title="Check for updates" aria-disabled={checking} onClick={() => void check()}><Icon name="refresh" /></button>
      )}
      {/* Not with the look of the bar. */}
      {shown && createPortal(<UpdateDialog version={shown} running={running} onClose={() => setShown(null)} />, document.body)}
    </div>
  );
}

/** What changed since the version that runs, and how to get this one. */
function UpdateDialog({ version, running, onClose }: { version: string; running: string; onClose: () => void }) {
  const [releases, setReleases] = useState<Release[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloading, setDownloading] = useState(false);
  const say = (error: unknown) => setError(String(error));

  useEffect(() => void invoke<Release[]>("list_changes").then(setReleases, (error) => { setReleases([]); say(error); }), []);

  async function install() {
    setError(null);
    setDownloading(true);
    // GitMiro closes when it succeeds.
    await invoke("install_update", { version }).catch((error) => {
      say(error);
      setDownloading(false);
    });
  }

  return (
    <dialog
      className="dialog update-dialog"
      aria-labelledby="update-title"
      aria-describedby="update-body"
      ref={showAndGiveBack}
    >
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void install();
        }}
      >
        <DialogHeader name="update" icon="download" title={`Version ${version} is available`}>
          <p>You are on {running}. Here is what changed since then.</p>
        </DialogHeader>
        <div className="updates-changes">
          {releases?.map(({ tag_name, body }) => (
            <section key={tag_name}>
              <h3>{tag_name}</h3>
              <p>{changesText(body)}</p>
            </section>
          ))}
          {!releases && <p className="muted">Loading the changes…</p>}
          {releases?.length === 0 && <p className="muted">No release notes found.</p>}
        </div>
        {downloading && <progress aria-label="Downloading the update" />}
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer>
          <button className="button button-secondary" type="button" onClick={() => void invoke("show_release", { version }).catch(say)}>Open on GitHub</button>
          <button className="button button-secondary" type="button" data-cancel data-first disabled={downloading} onClick={onClose}>Later</button>
          {navigator.platform.startsWith("Win") && (
            <button className="button button-primary" type="submit" disabled={downloading}>{downloading ? "Downloading…" : "Download and install"}</button>
          )}
        </footer>
      </form>
    </dialog>
  );
}
