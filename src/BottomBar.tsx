// Issue #73: the bar at the bottom of a repository and what it opens: who makes the commits, the line that signs them, and the
// quick actions. The version and its updates go at the end of the bar (issue #72).
import { type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { holds } from "./changed-files";
import { showAndGiveBack } from "./dialog";
import type { MenuItem } from "./menus";

export type Identity = { name: string | null; email: string | null };
/** Those of all the repositories, and those of this one, which replace them. */
export type Identities = { global_identity: Identity; local_identity: Identity };
export type SignOff = { enabled: boolean; format: string };

export function BottomBar({ name, email, onAuthor, onActions }: { name?: string; email?: string; onAuthor: () => void; onActions: () => void }) {
  return (
    <footer className="bottom-bar">
      <button type="button" title="Edit your Git identity" onClick={onAuthor}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M12 6c1.1 0 2 .9 2 2s-.9 2-2 2-2-.9-2-2 .9-2 2-2m0 10c2.7 0 5.8 1.29 6 2H6c.23-.72 3.31-2 6-2m0-12C9.79 4 8 5.79 8 8s1.79 4 4 4 4-1.79 4-4-1.79-4-4-4zm0 10c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z" />
        </svg>
        <span>{name ?? "Name not set"} &lt;{email ?? "Email not set"}&gt;</span>
      </button>
      <button type="button" title="Additional actions" onClick={onActions}>
        <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
          <path d="M11 21h-1l1-7H7.5c-.58 0-.57-.32-.38-.66.19-.34.05-.08.07-.12C8.48 10.94 10.42 7.54 13 3h1l-1 7h3.5c.49 0 .56.33.47.51l-.07.15C12.96 17.55 11 21 11 21z" />
        </svg>
        Actions
      </button>
    </footer>
  );
}

/** It stays open, with what is typed, until that is saved. */
function SaveDialog({ title, about, onSave, onClose, children }: {
  title: string; about: string; onSave: () => Promise<void>; onClose: () => void; children: ReactNode;
}) {
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save() {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      await onSave();
      onClose();
    } catch (error) {
      setError(String(error));
      setSaving(false);
    }
  }

  return (
    <dialog className="dialog save-dialog" aria-labelledby="save-title" aria-describedby="save-about" ref={showAndGiveBack}>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <h2 id="save-title">{title}</h2>
        <p id="save-about" className="muted">{about}</p>
        {children}
        {error && <p className="error-message" role="alert">{error}</p>}
        <footer>
          <button className="button button-secondary" type="button" data-cancel disabled={saving} onClick={onClose}>Cancel</button>
          <button className="button button-primary" type="submit">Save</button>
        </footer>
      </form>
    </dialog>
  );
}

export function AuthorDialog({ identities, onSave, onClose }: {
  identities: Identities; onSave: (global: Identity, local: Identity) => Promise<void>; onClose: () => void;
}) {
  const [global, setGlobal] = useState(identities.global_identity);
  const [local, setLocal] = useState(identities.local_identity);
  const field = (id: string, label: string, value: string | null, onChange: (value: string) => void, placeholder?: string | null) => (
    <div>
      <label htmlFor={id}>{label}</label>
      <input id={id} value={value ?? ""} placeholder={placeholder ?? undefined} spellCheck={false} onChange={(event) => onChange(event.target.value)} />
    </div>
  );
  return (
    <SaveDialog title="Git identity" about="Name and e-mail written on the commits you create." onSave={() => onSave(global, local)} onClose={onClose}>
      <fieldset className="identity">
        <legend>Global <span className="muted">all your repositories</span></legend>
        {field("global-name", "Name", global.name, (name) => setGlobal({ ...global, name }))}
        {field("global-email", "E-mail", global.email, (email) => setGlobal({ ...global, email }))}
      </fieldset>
      <fieldset className="identity">
        <legend>This repository <span className="muted">overrides the global identity</span></legend>
        {field("local-name", "Name", local.name, (name) => setLocal({ ...local, name }), global.name)}
        {field("local-email", "E-mail", local.email, (email) => setLocal({ ...local, email }), global.email)}
      </fieldset>
      <p className="muted">Leave empty to use the global identity (shown in grey).</p>
    </SaveDialog>
  );
}

export function SignOffDialog({ signOff, onSave, onClose }: { signOff: SignOff; onSave: (signOff: SignOff) => Promise<void>; onClose: () => void }) {
  const [{ enabled, format }, setSignOff] = useState(signOff);
  return (
    <SaveDialog title="Edit sign-off" about="Enable or disable the sign-off or adjust its format" onSave={() => onSave({ enabled, format })} onClose={onClose}>
      <label htmlFor="sign-off-format">Format</label>
      <input id="sign-off-format" value={format} spellCheck={false} onChange={(event) => setSignOff({ enabled, format: event.target.value })} />
      <p className="muted">This line ends the message of your commits. <code>%user</code> and <code>%email</code> are replaced with the name and the e-mail of the author.</p>
      <label className="amend-option">
        <input type="checkbox" checked={enabled} onChange={(event) => setSignOff({ enabled: event.target.checked, format })} />
        Enable sign-off for this repository
      </label>
    </SaveDialog>
  );
}

export function QuickActions({ actions, onClose }: { actions: MenuItem[]; onClose: () => void }) {
  const [filter, setFilter] = useState("");
  const [selected, setSelected] = useState(0);
  const found = actions.filter(({ label }) => holds(label, filter));

  function run(action?: MenuItem) {
    if (!action || action.blocked) return;
    flushSync(onClose); // the focus is back on what opened them
    action.run(document.activeElement as HTMLElement);
  }

  return (
    <dialog className="dialog quick-actions" aria-label="Actions" ref={showAndGiveBack}>
      <input
        type="search"
        role="combobox"
        aria-expanded="true"
        aria-controls="quick-actions"
        aria-activedescendant={found.length ? `quick-action-${selected}` : undefined}
        aria-label="Search for an action"
        placeholder="Search for an action or press ESC to close the dialog"
        value={filter}
        onChange={(event) => {
          setFilter(event.target.value);
          setSelected(0);
        }}
        onKeyDown={(event) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
          if (!step && event.key !== "Enter") return;
          event.preventDefault(); // else the same Enter also presses the button that has the focus again
          if (!step) run(found[selected]);
          else if (found[selected + step]) setSelected(selected + step);
        }}
      />
      <ul id="quick-actions" role="listbox" aria-label="Actions">
        {found.map((action, index) => (
          <li key={action.label} id={`quick-action-${index}`} role="option" aria-selected={index === selected} aria-disabled={!!action.blocked} onClick={() => run(action)}>
            {action.label}
          </li>
        ))}
      </ul>
      {!found.length && <p className="muted">No matching action.</p>}
      <footer>
        <button className="button button-secondary" type="button" data-cancel onClick={onClose}>Close</button>
      </footer>
    </dialog>
  );
}
