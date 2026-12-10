import assert from "node:assert/strict";
import { test } from "node:test";

import {
  collapseRuns,
  diffInput,
  parseEntries,
  parseEntry,
  parseKey,
  pressedColumns,
  renderInput,
} from "../src/notation.ts";

// The key and lines below were read from the real 1.6.1 headless server on
// 2026-12-06 while the witness project was open.
const KEY = "#P1 Up|P1 Down|P1 Left|P1 Right|P1 A|P1 B|P1 Select|P1 Start|";
const ENTRIES = ["|........|", "|.D......|", "|.D......|", "|.D.A....|"];
const POLLED = [true, false, null, true];

test("a key names one column a character, group by group", () => {
  const key = parseKey(KEY);
  assert.deepEqual(key.names, [
    "P1 Up",
    "P1 Down",
    "P1 Left",
    "P1 Right",
    "P1 A",
    "P1 B",
    "P1 Select",
    "P1 Start",
  ]);
});

test("a line has one slot a column, separators dropped", () => {
  assert.deepEqual(parseEntry("|.D......|"), [".", "D", ".", ".", ".", ".", ".", "."]);
  assert.deepEqual(parseEntry("|....|....|"), [".", ".", ".", ".", ".", ".", ".", "."]);
});

test("a line with the wrong number of columns is refused, not guessed at", () => {
  const key = parseKey(KEY);
  assert.throws(() => parseEntry("|.D|", key), /has 2 columns but the key names 8/);
});

test("frames come from the range's first frame, not from zero", () => {
  const key = parseKey(KEY);
  const lines = parseEntries(40, key, ENTRIES, POLLED);
  assert.deepEqual(
    lines.map((line) => line.frame),
    [40, 41, 42, 43],
  );
  assert.deepEqual(
    lines.map((line) => line.polled),
    [true, false, null, true],
  );
});

test("pressed columns are named, so a letter never has to be guessed at", () => {
  const key = parseKey(KEY);
  const [first, second] = parseEntries(0, key, ENTRIES.slice(1, 3), POLLED.slice(1, 3));
  assert.deepEqual(pressedColumns(key, first!), [{ name: "P1 Down", char: "D" }]);
  assert.deepEqual(pressedColumns(key, second!), [{ name: "P1 Down", char: "D" }]);
});

test("a range writes where the input changes; a hold shows as a gap in the frames", () => {
  const key = parseKey(KEY);
  const text = renderInput(parseEntries(0, key, ENTRIES, POLLED), { polled: true });
  const lines = text.split("\n");
  assert.equal(lines.length, 3, text);
  assert.match(lines[0]!, /^0 {2}\|\.\.\.\.\.\.\.\.\|$/);
  assert.match(lines[1]!, /^1 {2}\|\.D\.\.\.\.\.\.\| {2}\(lag\)$/);
  assert.match(lines[2]!, /^3 {2}\|\.D\.A\.\.\.\.\|$/);
});

test("every line can be asked for, which a small range needs", () => {
  const key = parseKey(KEY);
  const text = renderInput(parseEntries(0, key, ENTRIES, POLLED), { all: true, polled: true });
  assert.equal(text.split("\n").length, 4);
});

test("an unknown lag frame is marked as unknown, not as a lag frame", () => {
  const key = parseKey(KEY);
  const text = renderInput(parseEntries(0, key, ENTRIES.slice(2, 3), [null]), { polled: true });
  assert.match(text, /\(\?\)$/);
});

test("a run collapses to its first line and the line after it", () => {
  const key = parseKey(KEY);
  const lines = parseEntries(0, key, ["|........|", "|........|", "|........|", "|.D......|"]);
  assert.deepEqual(
    collapseRuns(lines).map((line) => line.frame),
    [0, 3],
  );
});

test("a diff names the frames an edit touched, by number", () => {
  const key = parseKey(KEY);
  const before = parseEntries(10, key, ["|........|", "|........|", "|........|"]);
  const after = parseEntries(10, key, ["|........|", "|.D......|", "|........|"]);
  assert.deepEqual(diffInput(before, after), [{ frame: 11, was: "|........|", now: "|.D......|" }]);
});

test("a write that adds frames reports the lines it made, not zero", () => {
  const key = parseKey(KEY);
  const after = parseEntries(0, key, ["|........|", "|.D......|"]);
  assert.deepEqual(diffInput([], after), [
    { frame: 0, was: "(no line)", now: "|........|" },
    { frame: 1, was: "(no line)", now: "|.D......|" },
  ]);
});
