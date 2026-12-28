// Issue #116: the links of the welcome page, and what GitMiro is made of.
import { invoke } from "@tauri-apps/api/core";
import { Fragment, type ReactNode, useState } from "react";
import { DialogHeader } from "./DialogHeader";
import { showAndGiveBack } from "./dialog";
import pages from "./pages.json";

/** What Rust opens in the browser: it has the same list, and only takes a name. */
type Page = keyof typeof pages;

/** Each with its licenses. */
const PROJECTS: [Page, ...Page[]][] = [
  ["Gitnuro", "GPL 3.0"],
  ["Git", "GPL 2.0"],
  ["Tauri", "MIT", "Apache 2.0"],
  ["Rust", "MIT", "Apache 2.0"],
  ["React", "MIT"],
  ["TypeScript", "Apache 2.0"],
  ["Vite", "MIT"],
  ["Notify", "CC0 1.0"],
  ["Serde", "MIT", "Apache 2.0"],
  ["uuid", "MIT", "Apache 2.0"],
  ["Rust for Windows", "MIT", "Apache 2.0"],
  ["Geist", "OFL 1.1"],
  ["Material Icons", "Apache 2.0"],
];

type OnError = (error: string | null) => void;

function PageLink({ name, onError }: { name: Page; onError: OnError }) {
  function show() {
    onError(null);
    invoke("show_page", { name }).catch((error) => onError(String(error)));
  }
  return <button type="button" title={pages[name]} onClick={show}>{name}</button>;
}

/** `children` comes first: the settings. */
export function WelcomeLinks({ children, onError }: { children: ReactNode; onError: OnError }) {
  const [about, setAbout] = useState(false);
  return (
    <div className="welcome-links">
      {children}
      <button type="button" onClick={() => setAbout(true)}>Additional information</button>
      <PageLink name="Report a bug" onError={onError} />
      <PageLink name="Source code" onError={onError} />
      {about && <AboutDialog onClose={() => setAbout(false)} />}
    </div>
  );
}

function AboutDialog({ onClose }: { onClose: () => void }) {
  const [error, setError] = useState<string | null>(null);
  return (
    <dialog className="dialog about-dialog" aria-labelledby="about-title" aria-describedby="about-body" ref={showAndGiveBack}>
      <DialogHeader name="about" icon="logo_branch" title="GitMiro">
        <p>
          A Git client to manage multiple repositories with a modern experience and a live visual representation of their state. It began as
          a modified Gitnuro, and looked at so many Git repositories that it went “miro” (French slang for short-sighted).
        </p>
      </DialogHeader>
      <p>GitMiro, like Gitnuro before it, has been possible thanks to the following open source projects:</p>
      <ul className="projects">
        {PROJECTS.map(([project, ...licenses]) => (
          <li key={project}>
            <PageLink name={project} onError={setError} />
            <span>
              {licenses.map((license, index) => <Fragment key={license}>{index > 0 && " or "}<PageLink name={license} onError={setError} /></Fragment>)}
            </span>
          </li>
        ))}
      </ul>
      {error && <p className="error-message" role="alert">{error}</p>}
      <footer>
        <button className="button button-secondary" type="button" data-cancel data-first onClick={onClose}>Close</button>
      </footer>
    </dialog>
  );
}
