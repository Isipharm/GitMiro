// Issue #64: the readings that can be long: a search in the history, the blame and the versions of a file. Issue #129: those that
// are not, whose place changes in one go once they are done.
import { invoke } from "@tauri-apps/api/core";
import { type ReactElement, cloneElement, useEffect, useRef, useState } from "react";

/** Runs `command`. The function returned, made for the end of an effect, stops its Git: the answer then goes nowhere. */
export function startReading<T>(command: string, args: Record<string, unknown>, onAnswer: (answer: T) => void, onError: (error: string) => void): () => void {
  const reading = Math.floor(Math.random() * 2 ** 32); // no number is used again, not even once the page is loaded again
  let awaited = true;
  const end = <A>(then: (answer: A) => void) => (answer: A) => {
    if (awaited) then(answer);
    awaited = false;
  };
  invoke<T>(command, { ...args, reading }).then(end(onAnswer), end((error: unknown) => onError(String(error))));
  return () => {
    if (awaited) void invoke("stop_reading", { reading });
    awaited = false;
  };
}

/** What `read` gives for `of`, each time that it changes; `wait` until then. */
export function useRead<T>(of: string | null, read: () => Promise<T>): { value?: T; error?: string; wait: boolean } {
  const [last, setLast] = useState<{ of: string | null; value?: T; error?: string }>({ of: null });
  useEffect(() => {
    if (of === last.of) return; // back to the one that still shows
    if (of === null) return setLast({ of });
    let awaited = true;
    const end = (answer: { value?: T; error?: string }) => { if (awaited) setLast({ of, ...answer }); };
    read().then((value) => end({ value }), (error) => end({ error: String(error) }));
    return () => { awaited = false; };
  }, [of]);
  return of === last.of ? { ...last, wait: false } : { wait: of !== null };
}

/** `value` or, while `wait`, what it was before: as in the original app, a reading that is soon over does not show. */
export function useKept<T>(wait: boolean, value: T): T {
  const last = useRef(value);
  if (!wait) last.current = value;
  return last.current;
}

/** The same for an element, which nothing reaches meanwhile: it is no longer what the page says it is. */
export function Kept({ wait, children }: { wait: boolean; children: ReactElement<{ inert?: boolean }> }) {
  const kept = useKept(wait, children);
  return wait ? cloneElement(kept, { inert: true }) : kept;
}
