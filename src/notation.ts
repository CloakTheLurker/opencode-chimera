/**
 * The movie's input text, read the way Chimera writes it.
 *
 * Measured against the synthetic core on 2026-12-06:
 *
 *   key     "#P1 Up|P1 Down|P1 Left|P1 Right|P1 A|P1 B|P1 Select|P1 Start|"
 *   entries "|.D......|"   one line a frame
 *   polled  [true, false, null]   one value a frame
 *
 * A group of columns is separated by '|', with '|' at both ends. One character
 * a column: '.' is released, a letter is pressed, an axis is a number.
 *
 * The plugin reads this text and never invents a letter: writes go through the
 * engine's own `set_buttons` and `press_buttons`, which take button names, so a
 * character the engine would not accept can never be produced here. Lines taken
 * from `get_input` go back unchanged through `set_input`.
 */

export interface MovieKey {
  /** Column names in movie order. A line has one character a name, in this order. */
  names: string[];
}

export interface InputLine {
  frame: number;
  /** The line as the movie holds it, separators included. */
  text: string;
  /** One character a column, separators removed. */
  slots: string[];
  /** Whether the game read its input on this frame; null when not known. */
  polled: boolean | null;
}

export class InputTextError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InputTextError";
  }
}

/** Splits a key such as "#A|B|C|" into its columns, in movie order. */
export function parseKey(key: string): MovieKey {
  if (typeof key !== "string" || key.length === 0) {
    throw new InputTextError("The movie's key is empty, so the input columns are unknown.");
  }
  const body = key.startsWith("#") ? key.slice(1) : key;
  const names = splitSeparated(body);
  if (names.length === 0) throw new InputTextError(`The movie's key holds no columns: ${key}`);
  return { names };
}

/** Splits one entry line into its columns. */
export function parseEntry(entry: string, key?: MovieKey): string[] {
  const slots = splitSeparated(entry).flatMap((group) => [...group]);
  if (key && slots.length !== key.names.length) {
    throw new InputTextError(
      `An input line has ${slots.length} columns but the key names ${key.names.length}: ${entry}`,
    );
  }
  return slots;
}

/**
 * Pairs the entries of a `get_input` answer with their frames and polled flags.
 */
export function parseEntries(
  from: number,
  key: MovieKey,
  entries: readonly string[],
  polled?: readonly (boolean | null)[],
): InputLine[] {
  return entries.map((text, index) => ({
    frame: from + index,
    text,
    slots: parseEntry(text, key),
    polled: polled?.[index] ?? null,
  }));
}

/** The columns that are not released on a line, as names with their character. */
export function pressedColumns(key: MovieKey, line: InputLine): { name: string; char: string }[] {
  const pressed: { name: string; char: string }[] = [];
  line.slots.forEach((char, index) => {
    if (char !== "." && char !== "-") pressed.push({ name: key.names[index] ?? `column ${index}`, char });
  });
  return pressed;
}

export interface RenderOptions {
  /** Every line, or only the lines whose text is not the one before. Default: only changes. */
  all?: boolean;
  /** Append "(lag)" where the game did not read the input, and "(?)" where that is unknown. */
  polled?: boolean;
  /** The most lines to write. 200 when left out. */
  limit?: number;
}

/**
 * Writes input lines for a model to read: the frame, the line, and what the
 * lag flags say, with runs of identical lines collapsed.
 */
export function renderInput(lines: readonly InputLine[], options: RenderOptions = {}): string {
  const limit = options.limit ?? 200;
  const collapsed = options.all === true ? lines : collapseRuns(lines);
  const shown = collapsed.slice(0, limit);
  const width = String(lines.at(-1)?.frame ?? 0).length;
  const out = shown.map((line) => {
    const frame = String(line.frame).padStart(width, " ");
    const flags: string[] = [];
    if (options.polled === true && line.polled === false) flags.push("lag");
    if (options.polled === true && line.polled === null) flags.push("?");
    return `${frame}  ${line.text}${flags.length ? `  (${flags.join(" ")})` : ""}`;
  });
  if (collapsed.length > shown.length) {
    out.push(`... ${collapsed.length - shown.length} more lines`);
  }
  return out.join("\n");
}

/** Keeps the first line of each run and the first line after it ends. */
/** Keeps the first line of each run of identical input, so a gap means a hold. */
export function collapseRuns(lines: readonly InputLine[]): InputLine[] {
  const out: InputLine[] = [];
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]!;
    const before = lines[index - 1];
    if (!before || before.text !== line.text) out.push(line);
  }
  return out;
}

export interface InputChange {
  frame: number;
  was: string;
  now: string;
}

/**
 * The lines that differ between two ranges, by frame. This is what a write
 * reports: the few lines an edit touched, not the range around them.
 */
export function diffInput(
  before: readonly InputLine[],
  after: readonly InputLine[],
): InputChange[] {
  const previous = new Map(before.map((line) => [line.frame, line.text]));
  const changes: InputChange[] = [];
  for (const line of after) {
    const was = previous.get(line.frame);
    // A line the movie did not have before is a change as much as one that
    // differs: a write past the end adds frames, and reporting "0 changed" for
    // the frames it just made would be a lie.
    if (was === undefined) changes.push({ frame: line.frame, was: "(no line)", now: line.text });
    else if (was !== line.text) changes.push({ frame: line.frame, was, now: line.text });
  }
  return changes;
}

/** The '|'-separated groups of a line, with the outer separators dropped. */
function splitSeparated(text: string): string[] {
  const trimmed = text.trim();
  if (!trimmed.includes("|")) return trimmed ? [trimmed] : [];
  const parts = trimmed.split("|");
  if (parts.length > 0 && parts[0] === "") parts.shift();
  if (parts.length > 0 && parts[parts.length - 1] === "") parts.pop();
  return parts;
}
