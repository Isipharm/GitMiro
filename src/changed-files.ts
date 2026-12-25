// The rows of a list of changed files (issue #65): the files one under the other, or the tree of their folders; what the
// filter keeps of them; what the arrow keys do.

export type FileRow<T> = { file: T; name: string; depth: number };
/** A folder of the tree, with every file under it; the filter keeps `shown` of them. */
export type FolderRow<T> = { folder: string; name: string; depth: number; files: T[]; shown: number; folded: boolean };
export type Row<T> = FileRow<T> | FolderRow<T>;

// A Mac can store an accent as a letter and a mark: a keyboard types one character.
const plain = (text: string) => text.normalize().toLowerCase();

/** Whether a text holds that of a filter, whatever the case and the spaces around it. */
export const holds = (text: string, filter: string) => plain(text).includes(plain(filter.trim()));

/** The files whose path holds the text of the filter. */
export function matching<T extends { path: string }>(files: T[], filter = ""): T[] {
  return filter.trim() ? files.filter(({ path }) => holds(path, filter)) : files;
}

/** The rows that show, in order; the filter keeps `kept` of the `files`. As in the Kotlin app, the tree has one row for each
 * level, sorts files and folders together and leaves a folded folder folded when the filter finds something in it. */
export function fileRows<T extends { path: string }>(files: T[], kept: T[], tree: boolean, folded: ReadonlySet<string>): Row<T>[] {
  if (!tree) return kept.map((file) => ({ file, name: file.path, depth: 0 }));
  const shown = new Set(kept);
  // A folder comes before the names that only start like it: "/" counts as the first character.
  const sorted = files.map((file) => ({ file, key: file.path.replace(/\//g, "\0") }))
    .sort((left, right) => Number(left.key > right.key) - Number(left.key < right.key));
  const rows: Row<T>[] = [];
  const around: FolderRow<T>[] = []; // the folders of the last file, from the outermost
  for (const { file } of sorted) {
    const names = file.path.split(/\/(?!$)/); // a nested repository is listed with a final slash
    const name = names.pop() ?? "";
    let depth = 0;
    while (depth < names.length && around[depth]?.name === names[depth]) depth++;
    around.length = depth;
    for (; depth < names.length; depth++) {
      const folder = names.slice(0, depth + 1).join("/");
      const row = { folder, name: names[depth], depth, files: [], shown: 0, folded: folded.has(folder) };
      if (!around.some((outer) => outer.folded)) rows.push(row);
      around.push(row);
    }
    for (const row of around) {
      row.files.push(file);
      if (shown.has(file)) row.shown++;
    }
    if (shown.has(file) && !around.some((outer) => outer.folded)) rows.push({ file, name, depth });
  }
  return rows.filter((row) => "file" in row || row.shown);
}

/** What a folder says of its files: how many there are and the filter keeps, then how many selected ones it hides folded. */
export function folderCount<T>({ files, shown, folded }: FolderRow<T>, isSelected: (file: T) => boolean = () => false) {
  const selected = folded ? files.filter(isSelected).length : 0;
  return `${shown < files.length ? `${shown} of ` : ""}${files.length}${selected ? `, ${selected} selected` : ""}`;
}

/** What a key does on the row `at`: the row to go to, which may not exist, or the folder to fold or unfold. */
export function arrowKey<T>(rows: Row<T>[], at: number, key: string): number | string | null {
  const row = rows[at];
  const folder = "file" in row ? null : row;
  if (key === "ArrowUp") return at - 1;
  if (key === "ArrowDown" || (key === "ArrowRight" && folder && !folder.folded)) return at + 1;
  if (folder && (key === "ArrowRight" || (key === "ArrowLeft" && !folder.folded))) return folder.folder;
  if (key !== "ArrowLeft") return null;
  let outer = at - 1;
  while (outer >= 0 && rows[outer].depth >= row.depth) outer--;
  return outer;
}

/** The Git path of a folder, which its files start with. */
export function folderBytes({ files, depth }: FolderRow<{ path_bytes: number[] }>): number[] {
  const bytes = files[0].path_bytes;
  let end = -1;
  for (let level = 0; level <= depth; level++) end = bytes.indexOf(47, end + 1);
  return bytes.slice(0, end);
}
