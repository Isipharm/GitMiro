// Syntax colors of the diff (issue #63): the three classes and the languages of the Kotlin app, from one table and one
// tokenizer. Strings are only recognized so that nothing is colored inside them.
import type { Hunk } from "./diff-selection";

/** `changed`: what is different in the other version of the line (see changed-parts.ts). */
export type Token = { text: string; kind: "keyword" | "annotation" | "comment" | "changed" | null };
/** What can span several lines, and the text that ends it. */
type Block = { close: string; kind: "comment" | null };

type Rules = {
  keywords: string;
  /** Regular expressions; `mark` finds the keywords that are not a plain word. */
  comment?: string;
  annotation?: string;
  mark?: string;
  quotes?: string;
  /** Opening and closing marks: comments, then strings. */
  comments?: Array<[string, string]>;
  strings?: Array<[string, string]>;
  ignoreCase?: boolean;
  /** A word before a colon is a key, not a keyword. */
  keys?: boolean;
};
type Language = { pattern: RegExp; keywords: Set<string>; blocks: Map<string, Block>; ignoreCase: boolean };

const HASH = { comment: String.raw`(?<!\S)#.*`, comments: [] };
const AT = String.raw`@[\w.:]+`;
const DIRECTIVE = String.raw`^\s*#\s*\w+`;
const TEXT_BLOCK: Array<[string, string]> = [['"""', '"""']];

const RULES: Record<string, Rules> = {
  "kt kts": {
    annotation: AT,
    strings: TEXT_BLOCK,
    keywords: "abstract actual annotation as break by catch class companion const constructor continue crossinline data do dynamic else enum expect external false final finally for fun if import in infix init inline inner interface internal is lateinit noinline null object open operator out override package private protected public reified return sealed super suspend tailrec this throw true try typealias val value var vararg when where while",
  },
  rs: {
    annotation: String.raw`#!?\[[^\]]*\]?`,
    quotes: '"', // `'a` is a lifetime
    keywords: "as async await break const continue crate dyn else enum extern false fn for if impl in let loop match mod move mut pub ref return self Self static struct super trait true type union unsafe use where while",
  },
  "js jsx mjs cjs ts tsx mts cts vue astro svelte": {
    annotation: AT,
    comments: [["/*", "*/"], ["<!--", "-->"]],
    strings: [["`", "`"]],
    keys: true,
    mark: String.raw`\bdefault(?=\s*:)`,
    keywords: "abstract any as async await boolean break case catch class const constructor continue debugger declare default delete do else enum export extends false finally for from function get if implements import in instanceof interface is keyof let module namespace never new null number of package private protected public readonly require return satisfies set static string super switch symbol this throw true try type typeof undefined unknown var void while with yield",
  },
  "py pyi": {
    ...HASH,
    annotation: String.raw`^\s*@[\w.]+`,
    strings: [...TEXT_BLOCK, ["'''", "'''"]],
    keywords: "False None True and as assert async await break class continue def del elif else except finally for from global if import in is lambda nonlocal not or pass raise return try while with yield",
  },
  java: {
    annotation: AT,
    strings: TEXT_BLOCK,
    keywords: "abstract assert boolean break byte case catch char class const continue default do double else enum extends false final finally float for goto if implements import instanceof int interface long native new null package permits private protected public record return sealed short static strictfp super switch synchronized this throw throws transient true try var void volatile while yield",
  },
  cs: {
    annotation: String.raw`^\s*\[[^\]]*\]`,
    mark: DIRECTIVE,
    strings: TEXT_BLOCK,
    keywords: "abstract as async await base bool break byte case catch char checked class const continue decimal default delegate do double else enum event explicit extern false finally fixed float for foreach get goto if implicit in init int interface internal is lock long nameof namespace new null object operator out override params partial private protected public readonly record ref required return sbyte sealed set short sizeof stackalloc static string struct switch this throw true try typeof uint ulong unchecked unsafe ushort using var virtual void volatile when where while with yield",
  },
  "c cc cpp cxx h hh hpp": {
    mark: DIRECTIVE,
    keywords: "asm auto bool break case catch char class const constexpr continue default delete do double else enum explicit extern false final float for friend goto if inline int long mutable namespace new noexcept nullptr operator override private protected public register return short signed sizeof static struct switch template this throw true try typedef typename union unsigned using virtual void volatile while",
  },
  php: {
    comment: String.raw`//.*|(?<!\S)#(?!\[).*`,
    annotation: String.raw`#\[[^\]]*\]?|@@\w+`,
    keywords: "abstract and array as break callable case catch class clone const continue declare default die do echo else elseif empty enddeclare endfor endforeach endif endswitch endwhile enum eval exit extends false final finally fn for foreach function global goto if implements include include_once instanceof insteadof interface isset list match namespace new null or print private protected public readonly require require_once return static switch this throw trait true try unset use var while xor yield",
  },
  sql: {
    comment: "--.*",
    ignoreCase: true,
    keywords: "ADD ALL ALTER AND ANY AS ASC BEGIN BETWEEN BIGINT BIT BY CASCADE CASE CAST CATCH CHAR CHECK CLOSE CLUSTERED COALESCE COLUMN COMMIT CONSTRAINT CONVERT COUNT CREATE CROSS CURRENT CURSOR DATABASE DATE DATETIME DATETIME2 DEALLOCATE DECIMAL DECLARE DEFAULT DELETE DESC DISTINCT DROP EACH ELSE END EXCEPT EXEC EXECUTE EXISTS FALSE FETCH FIRST FLOAT FOR FOREIGN FROM FULL FUNCTION GO GRANT GROUP HAVING IDENTITY IF ILIKE IN INDEX INNER INSERT INT INTEGER INTERSECT INTERVAL INTO IS ISNULL JOIN KEY LAST LEFT LIKE LIMIT MAX MERGE MIN NEXT NOCOUNT NONCLUSTERED NOT NULL NULLIF NVARCHAR OF OFF OFFSET ON OPEN OR ORDER OUT OUTER OUTPUT OVER PARTITION PIVOT PRIMARY PRINT PROC PROCEDURE RAISERROR REAL RECURSIVE REFERENCES REPLACE RETURN RETURNING RETURNS REVOKE RIGHT ROLLBACK ROW ROW_NUMBER ROWS SAVEPOINT SCHEMA SELECT SEQUENCE SET SMALLINT SUM TABLE TEXT THEN THROW TIME TIMESTAMP TO TOP TRAN TRANSACTION TRIGGER TRUE TRUNCATE TRY TYPE UNION UNIQUE UNIQUEIDENTIFIER UPDATE USE USING VALUES VARBINARY VARCHAR VIEW WHEN WHERE WHILE WITH",
  },
  rb: {
    ...HASH,
    keywords: "BEGIN END __ENCODING__ __FILE__ __LINE__ alias and begin break case class def defined do else elsif end ensure false for if in module next nil not or redo rescue retry return self super then true undef unless until when while yield",
  },
  go: {
    strings: [["`", "`"]],
    keywords: "break case chan const continue default defer else fallthrough false for func go goto if import interface map nil package range return select struct switch true type var",
  },
  dart: {
    annotation: AT,
    strings: [...TEXT_BLOCK, ["'''", "'''"]],
    keywords: "Function abstract as assert async await base break case catch class const continue covariant default deferred do dynamic else enum export extends extension external factory false final finally for get hide if implements import in interface is late library mixin new null of on operator part required rethrow return sealed set show static super switch sync this throw true try type typedef var void when while with yield",
  },
  swift: {
    annotation: String.raw`[@#]\w+`,
    strings: TEXT_BLOCK,
    keywords: "Any Self actor as associatedtype async await break case catch class continue default defer deinit do else enum extension fallthrough false fileprivate for func get guard if import in init inout internal is lazy let mutating nil open operator override private protocol public repeat rethrows return self set some static struct subscript super switch throw throws true try typealias var weak where while",
  },
  "scala sc": {
    annotation: AT,
    strings: TEXT_BLOCK,
    keywords: "abstract case catch class def do else enum extends false final finally for forSome given if implicit import lazy match new null object override package private protected return sealed super then this throw trait true try type using val var while with yield",
  },
  lua: {
    comment: String.raw`--(?!\[\[).*`,
    comments: [["--[[", "]]"]],
    strings: [["[[", "]]"]],
    keywords: "and break do else elseif end false for function goto if in local nil not or repeat return then true until while",
  },
  "m mm": {
    mark: String.raw`${DIRECTIVE}|@[a-z]+`,
    keywords: "BOOL CGFloat NO NSInteger NSNumber NSObject NSString NSUInteger YES auto break case char const continue default do double else enum extern float for goto id if int long nil nonatomic readonly readwrite register retain return self short signed sizeof static strong struct super switch typedef union unsafe_unretained unsigned void volatile weak while",
  },
  "sh bash zsh": {
    ...HASH,
    mark: String.raw`\[\[|\]\]`,
    strings: [["`", "`"]],
    keywords: "case coproc do done elif else esac export fi for function if in local return select then time until while",
  },
};

/** A longer line is not colored: it was generated, and would make too many elements. */
const MAX_LINE = 2000;

const literal = (text: string) => text.replace(/[\\^$.*+?()[\]{}|]/g, String.raw`\$&`);

function compile({ keywords, comment = "//.*", annotation = "(?!)", mark = "(?!)", quotes = `"'`, comments = [["/*", "*/"]], strings = [], ignoreCase = false, keys = false }: Rules): Language {
  const blocks = new Map<string, Block>([
    ...comments.map(([open, close]): [string, Block] => [open, { close, kind: "comment" }]),
    ...strings.map(([open, close]): [string, Block] => [open, { close, kind: null }]),
  ]);
  const letter = String.raw`[\p{L}\p{N}_$]`;
  const groups = {
    block: [...blocks.keys()].map(literal).join("|") || "(?!)",
    comment,
    string: [...quotes].map((quote) => String.raw`${quote}(?:\\.|[^${quote}\\])*${quote}?`).concat(String.raw`'(?:\\.|[^'\\])'`).join("|"),
    annotation,
    keyword: mark,
    // Neither a member (`event.type`) nor an attribute of a tag (`type="button"`).
    word: String.raw`(?<![.\p{L}\p{N}_$])${letter}+(?!${letter})(?!=[^=]${keys ? String.raw`|\??:` : ""})`,
  };
  return {
    pattern: new RegExp(Object.entries(groups).map(([name, source]) => `(?<${name}>${source})`).join("|"), "gu"),
    keywords: new Set(keywords.split(" ")),
    blocks,
    ignoreCase,
  };
}

/** The language of each extension, compiled when it is first asked for. */
const LANGUAGES = new Map(Object.entries(RULES).flatMap(([extensions, rules]) => {
  let language: Language | undefined;
  return extensions.split(" ").map((extension): [string, () => Language] => [`.${extension}`, () => (language ??= compile(rules))]);
}));

/** The tokens of a line that starts inside `block`, if any, and the block that its end leaves open. */
function tokenize(text: string, { pattern, keywords, blocks, ignoreCase }: Language, block: Block | null): [Token[], Block | null] {
  if (text.length > MAX_LINE) return [[{ text, kind: null }], block];
  const tokens: Token[] = [];
  const push = (part: string, kind: Token["kind"]) => {
    const last = tokens[tokens.length - 1];
    if (last?.kind === kind) last.text += part;
    else if (part) tokens.push({ text: part, kind });
  };
  let at = 0;
  while (at < text.length) {
    if (block) {
      const end = text.indexOf(block.close, at);
      const next = end < 0 ? text.length : end + block.close.length;
      push(text.slice(at, next), block.kind);
      at = next;
      if (end >= 0) block = null;
      continue;
    }
    pattern.lastIndex = at;
    const match = pattern.exec(text);
    if (!match) {
      push(text.slice(at), null);
      break;
    }
    push(text.slice(at, match.index), null);
    const [found] = match;
    const groups = match.groups!;
    if (groups.block) {
      block = blocks.get(found)!;
      push(found, block.kind);
    } else {
      push(found, groups.comment ? "comment"
        : groups.annotation ? "annotation"
        : groups.keyword || (groups.word && keywords.has(ignoreCase ? found.toUpperCase() : found)) ? "keyword"
        : null);
    }
    at = match.index + found.length;
  }
  return [tokens, block];
}

/** What a string follows, with the letters that may be stuck to its mark. */
const BEFORE_STRING = /(?:[=([{,:+%?&|]|=>|\breturn)\s*[$@rbfu]{0,2}$/i;

/** Whether `text`, a part of a file, starts inside a block: the end of one comes there before any start. The mark of a
 * string is both: one that is left alone ends a string when it ends a line, or goes on with a member, after something that
 * no string follows. */
function startsInside(text: string, open: string, close: string): boolean {
  if (open !== close) {
    const end = text.search(new RegExp(`${literal(close)}\\s*$`, "m"));
    return end >= 0 && !text.slice(0, end).includes(open);
  }
  const [before, after] = text.split(open, 2);
  return text.split(open).length % 2 === 0 && /^(?:[;,)\]} \t\r]*(?:\n|$)|\.\w)/.test(after)
    && !BEFORE_STRING.test(before) && !(open === "`" && /\w$/.test(before)); // html`…`
}

/** The part of a line from one character to another, with its colors. */
export function tokensBetween(tokens: Token[], from: number, to: number): Token[] {
  let at = 0;
  return tokens.flatMap(({ text, kind }) => {
    const part = text.slice(Math.max(0, from - at), Math.max(0, to - at));
    at += text.length;
    return part ? [{ text: part, kind }] : [];
  });
}

/** The tokens of each line of a hunk of the file `path`. */
export function highlight({ old_start, lines }: Hunk, path: string): Token[][] {
  const language = LANGUAGES.get(/\.[^.]*$/.exec(path)?.[0].toLowerCase() ?? "")?.();
  if (!language) return lines.map(({ text }) => [{ text, kind: null }]);
  const shown = lines.filter(({ kind }) => kind !== "removed").map(({ text }) => text).join("\n");
  const start = old_start > 1 ? [...language.blocks].find(([open, { close }]) => startsInside(shown, open, close)) : undefined;
  // The removed lines are read apart, each version of the file being a text of its own.
  let removed = start?.[1] ?? null;
  let current = removed;
  return lines.map(({ kind, text }) => {
    const [tokens, block] = tokenize(text, language, kind === "removed" ? removed : current);
    if (kind !== "added") removed = block;
    if (kind !== "removed") current = block;
    return tokens;
  });
}
