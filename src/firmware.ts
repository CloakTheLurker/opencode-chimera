/**
 * Finding a core's firmware in the build's own Firmware folder.
 *
 * A bundle ships its BIOS files there, but the names do not line up with
 * the ids a core declares: mGBA asks for `gba_bios.bin` and the CSX bundle
 * carries `GBA_bios.rom` — same 16384 bytes, same SHA1. `describe_core`
 * publishes each id's size and SHA1, so the match is by hash first, then
 * by exact file name, then by file stem, and only ever on a unique hit.
 * A firmware the current settings do not require (`requiredWhen`) is not
 * filled: a GB BIOS handed to a GBA boot is at best noise for the engine.
 */

import { createHash } from "node:crypto";
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

export interface FirmwareDecl {
  id: string;
  size?: unknown;
  sha1?: unknown;
  requiredWhen?: unknown;
  [key: string]: unknown;
}

export interface FirmwareMatch {
  path: string;
  /** How the file was identified: "sha1", "name" or "stem". */
  via: "sha1" | "name" | "stem";
}

/** Whether these settings make a declared firmware necessary, as far as the declaration can be read. */
export function firmwareRequired(decl: FirmwareDecl, settings: Record<string, unknown>): boolean {
  return requiredWhen(decl.requiredWhen, settings);
}

function requiredWhen(node: unknown, settings: Record<string, unknown>): boolean {
  if (!node || typeof node !== "object") return true;
  const record = node as Record<string, unknown>;
  if (Array.isArray(record.all)) return record.all.every((clause) => requiredWhen(clause, settings));
  if (Array.isArray(record.any)) return record.any.some((clause) => requiredWhen(clause, settings));
  if (typeof record.setting === "string") {
    const actual = settings[record.setting];
    if ("is" in record) return String(actual) === String(record.is);
    if ("isNot" in record) return String(actual) !== String(record.isNot);
    return true;
  }
  return true;
}

function stemOf(file: string): string {
  const base = path.basename(file);
  const dot = base.lastIndexOf(".");
  return (dot > 0 ? base.slice(0, dot) : base).toLowerCase();
}

/**
 * The firmware file for each declared id that this folder holds uniquely,
 * restricted to ids the settings require. Files are hashed only when
 * their size already matches a declared size, so a folder of many BIOS
 * files costs one directory read per open.
 */
export function matchFirmware(
  declared: readonly FirmwareDecl[],
  folder: string | undefined,
  settings: Record<string, unknown>,
): Map<string, FirmwareMatch> {
  const found = new Map<string, FirmwareMatch>();
  if (!folder) return found;
  let files: string[];
  try {
    files = readdirSync(folder)
      .map((name) => path.join(folder, name))
      .filter((full) => {
        try {
          return statSync(full).isFile();
        } catch {
          return false;
        }
      });
  } catch {
    return found;
  }
  if (files.length === 0) return found;

  const sizeOf = (full: string): number => {
    try {
      return statSync(full).size;
    } catch {
      return -1;
    }
  };
  const bySha1 = (decl: FirmwareDecl): string[] => {
    if (typeof decl.sha1 !== "string" || decl.sha1 === "") return [];
    const want = decl.sha1.toLowerCase();
    const wantedSize = typeof decl.size === "number" ? decl.size : undefined;
    return files.filter((full) => {
      if (wantedSize !== undefined && sizeOf(full) !== wantedSize) return false;
      try {
        return createHash("sha1").update(readFileSync(full)).digest("hex") === want;
      } catch {
        return false;
      }
    });
  };

  for (const decl of declared) {
    if (typeof decl.id !== "string" || decl.id === "" || !firmwareRequired(decl, settings)) continue;
    const tiers: { via: FirmwareMatch["via"]; hits: string[] }[] = [
      { via: "sha1", hits: bySha1(decl) },
      { via: "name", hits: files.filter((full) => path.basename(full).toLowerCase() === decl.id.toLowerCase()) },
      { via: "stem", hits: files.filter((full) => stemOf(full) === stemOf(decl.id)) },
    ];
    for (const tier of tiers) {
      if (tier.hits.length === 1) {
        found.set(decl.id, { path: tier.hits[0]!, via: tier.via });
        break;
      }
      if (tier.hits.length > 1) break; // ambiguous at the best tier: do not guess
    }
  }
  return found;
}
