// Absolute paths name the person whose machine they are from. In a shared session a path inside the workspace is
// written from the workspace folder (`./src/cart.ts`), which opens in a teammate's own checkout, and any other home
// folder is written as `~`, which keeps the rest of the path readable.

/** The folders of the person sharing. */
export interface LocalFolders {
  /** Workspace folders, and the same folders with their links resolved. */
  workspace: readonly string[];
  /** Home folders, likewise. */
  home: readonly string[];
}

// A separator as logs write it: `/`, `\`, `\\` in JSON inside text, `\/` as PHP escapes it, or percent-encoded.
const SEP = String.raw`(?:\\{1,8}/?|/|%2F|%5C)`;
// A path starts a word: after a letter or digit it is part of another path or of an address. A terminal color
// (`ESC[36m`) and a compiler flag (`-I/Users/…`) end in a letter too.
const START = String.raw`(?:(?<![\w.~-])|(?<=\[[\d;]{0,16}m)|(?<=(?:^|\s)-[A-Za-z])|(?=%2F|%5C))`;
const FILE_URL = String.raw`(?:file:(?:${SEP}){2}(?:localhost)?)?`;
/** The end of a folder's name: not the start of a longer one, such as `alice` in `alice-old`. */
const END = String.raw`(?![\w-]|\.\w)`;
const NAME = String.raw`(?!(?:Shared|Public|Default)\b)[^\s\\/"'\x60:;,<>|*?()\[\]{}%]{1,64}`;

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** Matches a known folder however its separators are written, or nothing for one too short to tell from a route. */
function folderPattern(folder: string, anywhere: boolean): RegExp | undefined {
  const drive = /^[A-Za-z]:/.test(folder);
  const names = folder.split(/[\\/]+/).filter(Boolean);
  if (names.length < 2) return undefined;
  const path = names.map((name, index) => (drive && !index ? `${name[0]}(?::|%3A)` : escape(name))).join(SEP);
  // A drive's path follows a third slash in a file URL; any other path begins with its separator.
  const letter = '(?<![A-Za-z])[A-Za-z](?::|%3A)';
  const lead = drive ? `(?:${SEP})?(?<![A-Za-z])` : `(?:${letter})?${SEP}`;
  return new RegExp(`${anywhere ? '' : START}${FILE_URL}${lead}${path}${END}`, 'gi');
}

const HOMES = [
  // `C:\Users\Ann Lee\`: a name with spaces only where a separator ends it.
  new RegExp(
    String.raw`${FILE_URL}(?:${SEP})?(?<![A-Za-z])[A-Za-z](?::|%3A)${SEP}(?:Users|Documents and Settings)${SEP}(?:[^\s\\/"'\x60:;,<>|*?%]{1,64}(?: [^\s\\/"'\x60:;,<>|*?%]{1,32}){1,2}(?=${SEP})|${NAME})`,
    'gi',
  ),
  // macOS, a data volume, and a Windows drive as WSL, Docker, Cygwin, and Git Bash mount it.
  new RegExp(
    String.raw`${START}${FILE_URL}(?:${SEP}(?:(?:mnt|host_mnt|cygdrive)${SEP})?[A-Za-z](?=${SEP})|${SEP}System${SEP}Volumes${SEP}Data)?${SEP}Users${SEP}${NAME}`,
    'g',
  ),
  // `/home/…` is also a common route, so only one that leads to a file, or to a dot folder, is taken for a path.
  new RegExp(String.raw`${START}${FILE_URL}${SEP}home${SEP}${NAME}(?=${SEP}[^\s"'<>]{0,512}\.[A-Za-z])`, 'g'),
];
// What every pattern above needs, so most text is passed over with one scan.
const MAYBE_HOME = /Users|home|Documents and Settings/i;

/** Rewrites the paths in a text, however many it has. */
export function pathShortener(folders: LocalFolders): (text: string) => string {
  const homes = [...new Set(folders.home)];
  const inHome = (folder: string) => homes.some((home) => home.length > 1 && folder.startsWith(home));
  const longestFirst = (list: readonly string[]) => [...new Set(list)].sort((a, b) => b.length - a.length);
  const known: { name: string; pattern: RegExp; to: string }[] = [];
  const add = (folder: string, to: string, anywhere: boolean) => {
    const pattern = folderPattern(folder, anywhere);
    if (pattern)
      known.push({
        name: folder
          .split(/[\\/]+/)
          .filter(Boolean)
          .at(-1)!
          .toLowerCase(),
        pattern,
        to,
      });
  };
  // A folder in the home folder is private wherever it is written, even inside an address.
  for (const folder of longestFirst(folders.workspace)) add(folder, '.', inHome(folder));
  for (const home of longestFirst(homes)) {
    add(home, '~', true);
    // Tools that keep a folder per project name it by its path, as in `-Users-alice-shop`.
    const names = home.split(/[\\/:]+/).filter(Boolean);
    if (names.length > 1)
      known.push({
        name: names
          .at(-1)!
          .replace(/[^A-Za-z0-9]/g, '-')
          .toLowerCase(),
        pattern: new RegExp(`-?\\b${names.map((name) => name.replace(/[^A-Za-z0-9]/g, '-')).join('--?')}(?!\\w)`, 'gi'),
        to: '-~',
      });
  }
  return (text) => {
    const lower = known.length ? text.toLowerCase() : text;
    for (const { name, pattern, to } of known) if (lower.includes(name)) text = text.replace(pattern, to);
    if (MAYBE_HOME.test(text)) for (const pattern of HOMES) text = text.replace(pattern, '~');
    return text;
  };
}
