/**
 * Just enough ZIP reading to open a game that ships as an archive.
 *
 * Measured on CSX 1.7.1: the engine refuses a `.zip` in a file slot whose
 * formats do not include `zip` ("file '…' is not a format slot '…' accepts"),
 * and a games folder organised by console is mostly archives. The plugin
 * therefore unpacks the one entry a slot can take into the work folder and
 * hands the engine that file instead. Stored and deflated entries only —
 * the two methods ROM archives use — read through the central directory,
 * so entry names and sizes are known before anything is written.
 */

import { inflateRawSync } from "node:zlib";

export interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  /** Offset of the entry's local header. */
  localOffset: number;
}

const EOCD_SIG = 0x06054b50;
const CENTRAL_SIG = 0x02014b50;
const LOCAL_SIG = 0x04034b50;

/** The entries a zip buffer declares, directories included. */
export function listZipEntries(data: Buffer, zipName: string): ZipEntry[] {
  const tail = Math.min(data.length, 65_557);
  let eocd = -1;
  for (let at = data.length - tail; at <= data.length - 22; at += 1) {
    if (data.readUInt32LE(at) === EOCD_SIG) eocd = at;
  }
  if (eocd < 0) throw new Error(`${zipName} is not a zip archive the plugin can read (no end-of-central-directory record).`);
  const total = data.readUInt16LE(eocd + 10);
  const cdSize = data.readUInt32LE(eocd + 12);
  const cdOffset = data.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) {
    throw new Error(`${zipName} is a zip64 archive, which the plugin does not unpack; extract it by hand and open the ROM.`);
  }
  const entries: ZipEntry[] = [];
  let at = cdOffset;
  for (let i = 0; i < total; i += 1) {
    if (at + 46 > data.length || data.readUInt32LE(at) !== CENTRAL_SIG) {
      throw new Error(`${zipName} has a damaged central directory, so the plugin cannot unpack it.`);
    }
    const nameLength = data.readUInt16LE(at + 28);
    const extraLength = data.readUInt16LE(at + 30);
    const commentLength = data.readUInt16LE(at + 32);
    entries.push({
      name: data.subarray(at + 46, at + 46 + nameLength).toString("utf8"),
      method: data.readUInt16LE(at + 10),
      compressedSize: data.readUInt32LE(at + 20),
      uncompressedSize: data.readUInt32LE(at + 24),
      localOffset: data.readUInt32LE(at + 42),
    });
    at += 46 + nameLength + extraLength + commentLength;
  }
  return entries;
}

/** One entry's bytes, inflated when the archive deflated it. */
export function unzipEntry(data: Buffer, entry: ZipEntry, zipName: string): Buffer {
  const at = entry.localOffset;
  if (at + 30 > data.length || data.readUInt32LE(at) !== LOCAL_SIG) {
    throw new Error(`${zipName} entry '${entry.name}' has a damaged local header.`);
  }
  const start = at + 30 + data.readUInt16LE(at + 26) + data.readUInt16LE(at + 28);
  const squeezed = data.subarray(start, start + entry.compressedSize);
  let out: Buffer;
  if (entry.method === 0) {
    out = Buffer.from(squeezed);
  } else if (entry.method === 8) {
    try {
      out = inflateRawSync(squeezed);
    } catch {
      throw new Error(`${zipName} entry '${entry.name}' does not inflate; the archive is damaged.`);
    }
  } else {
    throw new Error(
      `${zipName} entry '${entry.name}' uses zip compression method ${entry.method}, which the plugin cannot unpack (stored and deflate only); extract it by hand.`,
    );
  }
  if (out.length !== entry.uncompressedSize) {
    throw new Error(`${zipName} entry '${entry.name}' unpacks to ${out.length} bytes, not the ${entry.uncompressedSize} the archive declares.`);
  }
  return out;
}
