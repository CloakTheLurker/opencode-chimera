/**
 * The `chimera-tas` skill, registered from the package's own file.
 *
 * The text lives at `skills/chimera-tas/SKILL.md` so it reads and edits like
 * every other skill on this machine; the frontmatter is for that file, and the
 * body is what the model receives. Nothing is duplicated between the two.
 */

import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const SKILL_NAME = "chimera-tas";

const SKILL_FILE = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "skills",
  "chimera-tas",
  "SKILL.md",
);

/** The frontmatter, and the body after it. */
function splitFrontmatter(text: string): { head: Record<string, string>; body: string } {
  const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  if (!normalized.startsWith("---\n")) return { head: {}, body: normalized };
  const end = normalized.indexOf("\n---", 4);
  if (end === -1) return { head: {}, body: normalized };
  const head: Record<string, string> = {};
  for (const line of normalized.slice(4, end).split("\n")) {
    const colon = line.indexOf(":");
    if (colon > 0) head[line.slice(0, colon).trim()] = line.slice(colon + 1).trim();
  }
  return { head, body: normalized.slice(end + 4).replace(/^\n+/, "") };
}

export interface SkillText {
  name: string;
  description: string;
  path: string;
  content: string;
}

/** What `ctx.skill.transform` is given. */
export function skillText(): SkillText {
  const text = readFileSync(SKILL_FILE, "utf8");
  const { head, body } = splitFrontmatter(text);
  return {
    name: SKILL_NAME,
    description:
      head.description ??
      "Frame-based TAS work in Chimera through the chimera_* tools: look, change input, run frames, " +
        "search memory, branch, save. Both builds and both channels.",
    path: SKILL_FILE,
    content: body,
  };
}
