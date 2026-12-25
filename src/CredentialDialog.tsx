// Issue #67: the passwords and passphrases that Git, OpenSSH and gpg need while a command runs (`credentials.rs`).
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useEffect, useRef, useState } from "react";

type Question = {
  id: number;
  kind: "http" | "proxy" | "certificate" | "key" | "sign" | "host" | "other";
  /** The server, the key or the question itself. It comes from outside: only ever shown as text. */
  target: string;
  username: string | null;
  /** The last answer was refused. */
  again: boolean;
};

const PASSPHRASE = { label: "Passphrase", refusal: "Wrong passphrase. Try again." };
const TEXTS: Record<Question["kind"], { title: string; intro: string; label?: string; refusal?: string }> = {
  http: {
    title: "Sign in to the server",
    intro: "This server asks for a user name and a password:",
    label: "Password",
    refusal: "The server refused this user name or password. Try again.",
  },
  proxy: {
    title: "Sign in to the proxy",
    intro: "The proxy of the settings asks for a user name and a password:",
    label: "Password",
    refusal: "The proxy refused this user name or password. Try again.",
  },
  certificate: { title: "Unlock the certificate", intro: "A passphrase protects this client certificate:", ...PASSPHRASE },
  key: { title: "Unlock the SSH key", intro: "A passphrase protects this key:", ...PASSPHRASE },
  sign: { title: "Unlock the signing key", intro: "A passphrase protects the key that signs:", ...PASSPHRASE },
  host: { title: "Trust this SSH server?", intro: "Continue only if this is the fingerprint of the server:" },
  other: { title: "OpenSSH needs an answer", intro: "It asks:", label: "Answer", refusal: "This answer was refused. Try again." },
};

/** Closed by hand when React removes it: the browser then gives the focus back to where it was. */
function show(dialog: HTMLDialogElement) {
  dialog.showModal();
  dialog.querySelector<HTMLElement>("[data-first]")?.focus();
  return () => dialog.close();
}

/** Escape presses Cancel. */
function CredentialDialog({ question, onClose }: { question: Question; onClose: () => void }) {
  const { id, kind, target, username } = question;
  const { title, intro, label, refusal } = TEXTS[kind];
  const named = kind === "http" || kind === "proxy";
  const [message, setMessage] = useState(question.again ? refusal : undefined);
  const [visible, setVisible] = useState(false);
  // What is typed stays in the fields, never in the state of the page.
  const nameRef = useRef<HTMLInputElement>(null);
  const secretRef = useRef<HTMLInputElement>(null);
  const field = { autoComplete: "off", autoCapitalize: "off", spellCheck: false, onChange: () => setMessage(undefined) };

  async function answer(secret?: string) {
    try {
      await invoke("answer_credential", { id, username: nameRef.current?.value, secret });
      onClose();
    } catch (error) {
      setMessage(String(error));
    }
  }

  return (
    <dialog className="dialog branch-dialog" aria-labelledby="credential-title" aria-describedby="credential-body" ref={show}>
      <form onSubmit={(event) => { event.preventDefault(); void answer(label ? secretRef.current?.value : "yes"); }}>
        <h2 id="credential-title">{title}</h2>
        <div id="credential-body" className="conflict-confirm">
          <p>{intro}</p>
          <p className="credential-target">{target}</p>
          {message && <p className="error-message">{message}</p>}
        </div>
        {named && <>
          <label htmlFor="credential-name">User name</label>
          <input
            {...field}
            id="credential-name"
            ref={nameRef}
            defaultValue={username ?? ""}
            data-first={username ? undefined : ""}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              secretRef.current?.focus();
            }}
          />
        </>}
        {label && <>
          <label htmlFor="credential-secret">{label}</label>
          <div className="clone-parent">
            <input
              {...field}
              id="credential-secret"
              ref={secretRef}
              type={visible ? "text" : "password"}
              data-first={named && !username ? undefined : ""}
            />
            <button
              className="button button-secondary"
              type="button"
              aria-label={`${visible ? "Hide" : "Show"} the ${label.toLowerCase()}`}
              onClick={() => { setVisible(!visible); secretRef.current?.focus(); }}
            >
              {visible ? "Hide" : "Show"}
            </button>
          </div>
        </>}
        <footer>
          <button className="button button-secondary" type="button" data-cancel data-first={label ? undefined : ""} onClick={() => void answer()}>Cancel</button>
          <button className="button button-primary" type="submit">Continue</button>
        </footer>
      </form>
    </dialog>
  );
}

/** The questions of the commands that run, one at a time. */
export function Credentials() {
  const [questions, setQuestions] = useState<Question[]>([]);
  const close = (id: number) => setQuestions((asked) => asked.filter((question) => question.id !== id));
  useEffect(() => {
    const listening = [
      listen<Question>("credential-question", ({ payload }) => setQuestions((asked) => [...asked, payload])),
      listen<number>("credential-closed", ({ payload }) => close(payload)),
    ];
    // A page that was loaded again does not show what was asked before: without an identifier, all of it is refused.
    void Promise.all(listening).then(() => invoke("answer_credential", {}));
    return () => listening.forEach((unlisten) => void unlisten.then((stop) => stop()));
  }, []);
  const [question] = questions;
  return question && <CredentialDialog key={question.id} question={question} onClose={() => close(question.id)} />;
}
