import { useEffect, useState } from "react";
import { gravatarUrl } from "./gravatar";
import { useSettings } from "./SettingsProvider";

/** The picture that Gravatar has of an author, else the first letter of their name (issue #70). Their name is next to it. */
export function Avatar({ name, email }: { name: string; email: string }) {
  const provider = useSettings().avatar_provider;
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    setUrl(null);
    if (provider === "none" || !email.trim()) return;
    let shown = true;
    gravatarUrl(email).then((url) => shown && setUrl(url), () => {}); // the letter stays
    return () => { shown = false; };
  }, [provider, email]);
  return (
    <span className="avatar" aria-hidden="true">
      {(Array.from(name.trim())[0] ?? "#").toUpperCase()}
      {url && <img src={url} alt="" referrerPolicy="no-referrer" onError={() => setUrl(null)} />}
    </span>
  );
}
