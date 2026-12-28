// Issue #73: the bar at the bottom of a repository and what it opens: who makes the commits, the line that signs them, and the
// quick actions. The bar is that of the window: the version and its updates are at its end (UpdateCheck.tsx).
import { type ComponentProps, type ReactNode, useState } from "react";
import { flushSync } from "react-dom";
import { holds } from "./changed-files";
import { showAndGiveBack } from "./dialog";
import { DialogHeader } from "./DialogHeader";
import { Icon } from "./icons";
import type { MenuItem } from "./menus";

export type Identity = { name: string | null; email: string | null };
/** Those of all the repositories, and those of this one, which replace them. */
export type Identities = { global_identity: Identity; local_identity: Identity };
export type SignOff = { enabled: boolean; format: string };

export function BottomBar({ name, email, onAuthor, onActions }: { name?: string; email?: string; onAuthor: () => void; onActions: () => void }) {
  return (
    <>
      <button type="button" title="Edit your Git identity" onClick={onAuthor}>
        <span>{name ?? "Name not set"} &lt;{email ?? "Email not set"}&gt;</span>
        <Icon name="edit" size={12} />
      </button>
      <button type="button" title="Additional actions" onClick={onActions}>
        <Icon name="bolt" />
        Actions
      </button>
    </>
  );
}

/** It stays open, with what is typed, until that is saved. */
function SaveDialog({ icon, title, about, onSave, onClose, children }: Pick<ComponentProps<typeof DialogHeader>, "icon" | "title"> & {
  about: string; onSave: () => Promise<void>; onClose: () => void; children: ReactNode;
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
    <dialog className="dialog save-dialog" aria-labelledby="save-title" aria-describedby="save-body" ref={showAndGiveBack}>
      <form onSubmit={(event) => { event.preventDefault(); void save(); }}>
        <DialogHeader name="save" icon={icon} title={title}><p>{about}</p></DialogHeader>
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
  const [letter] = (local.name?.trim() || global.name?.trim() || "?").toUpperCase();
  return (
    <SaveDialog
      icon={<span className="avatar avatar-letter" aria-hidden="true">{letter}</span>}
      title="Git identity" about="Name and e-mail written on the commits you create." onSave={() => onSave(global, local)} onClose={onClose}>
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
    <SaveDialog icon="sign" title="Edit sign-off" about="Enable or disable the sign-off or adjust its format" onSave={() => onSave({ enabled, format })} onClose={onClose}>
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
            {action.icon && <Icon name={action.icon} size={24} />}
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
