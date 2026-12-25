// Issue #72: what changed in a newer GitMiro.

export type Release = { tag_name: string; body: string | null };

/** The notes that GitHub writes for a release ("## What's Changed", "* Title by @user in <address of the pull request>",
 * "**Full Changelog**: …") as a plain list. */
export function changesText(notes: string | null): string {
  const lines = (notes ?? "").split("\n").map((line) => line.trim())
    .filter((line) => line && !line.startsWith("#") && !line.startsWith("**Full Changelog**"))
    .map((line) => line.replace(/^[*-] /, "• ").replace(/ by @\S+ in https:\/\/github\.com\/\S+\/pull\/(\d+)/g, " (#$1)"));
  return lines.join("\n") || "No details.";
}
