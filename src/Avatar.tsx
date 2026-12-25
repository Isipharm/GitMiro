import { useEffect, useState } from "react";
import { gravatarUrl } from "./gravatar";
import { useSettings } from "./SettingsProvider";

/** The picture that Gravatar has of an author, else the first letter of their name (issue #70). Their name is next to it. Never
 * both: a picture may have transparent parts. */
export function Avatar({ name, email }: { name: string; email: string }) {
  const provider = useSettings().avatar_provider;
  const [url, setUrl] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    setUrl(null);
    setLoaded(false);
    if (provider === "none" || !email.trim()) return;
    let shown = true;
    gravatarUrl(email).then((url) => shown && setUrl(url), () => {}); // the letter stays
    return () => { shown = false; };
  }, [provider, email]);
  return (
    <span className={loaded ? "avatar" : "avatar avatar-letter"} aria-hidden="true">
      {!loaded && (Array.from(name.trim())[0] ?? "#").toUpperCase()}
      {url && <img src={url} alt="" referrerPolicy="no-referrer" onLoad={() => setLoaded(true)} onError={() => setUrl(null)} />}
    </span>
  );
}
