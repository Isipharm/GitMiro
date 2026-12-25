// Issue #64: the readings that can be long: a search in the history, the blame and the versions of a file.
import { invoke } from "@tauri-apps/api/core";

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
