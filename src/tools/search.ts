/**
 * `chimera_search`: a RAM search as one routine.
 *
 * The fork has the four steps as four tools, which costs four turns to narrow
 * one value. Base has `search_steps`, which runs the rounds in the engine. This
 * tool offers one shape for both: a single step, or a list of them, run in
 * order, with the counts each left.
 */

import type { Info } from "@opencode/plugin/promise/tool";

import type { Guard } from "../policy.ts";

import { hasParam, hasTool } from "../capabilities.ts";
import type { ChimeraClient } from "../mcp/client.ts";
import type { Sessions } from "../session.ts";
import { ANY_OUTPUT, answer, clamp, machineOf, showValue } from "./shared.ts";

interface SearchStep {
  frame?: number;
  op: string;
  value?: number;
  previous?: boolean;
  domain?: string;
  size?: number;
  big_endian?: boolean;
}

interface SearchTool {
  action: "start" | "filter" | "results" | "undo" | "steps";
  domain?: string;
  size?: number;
  big_endian?: boolean;
  op?: string;
  value?: number;
  previous?: boolean;
  limit?: number;
  steps?: SearchStep[];
}

export function searchTool(sessions: Sessions, guard: Guard): Info {
  return {
    name: "search",
    output: ANY_OUTPUT,
    description:
      "A RAM search over the machine: start over a domain with a value size, filter by a value or by what was remembered, " +
      "read what is left, undo a filter. Or give steps: each names a frame to reach first and an op, and the answer says " +
      "how many candidates each step left. One call, not four.",
    input: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["start", "filter", "results", "undo", "steps"] },
        domain: { type: "string", description: "start: a domain or bus from list_memory." },
        size: { type: "integer", enum: [1, 2, 4], description: "start: bytes a value is. 1 when left out." },
        big_endian: { type: "boolean", description: "start: byte order for values wider than a byte." },
        op: {
          type: "string",
          enum: ["equal", "not_equal", "greater", "greater_or_equal", "less", "less_or_equal"],
          description:
            "filter: how the value now compares. With no value, it compares with the value remembered from the " +
            "round before: not_equal keeps what changed, equal keeps what did not.",
        },
        value: { type: "number", description: "filter: what to compare with. Left out compares with the remembered value." },
        previous: { type: "boolean", description: "filter: compare with the value remembered rather than a given one." },
        limit: { type: "integer", minimum: 1, maximum: 500, description: "results: how many to answer. 20 when left out." },
        steps: {
          type: "array",
          maxItems: 20,
          description: "steps: rounds run in one call. Each may name a frame to reach, as seek does.",
          items: {
            type: "object",
            properties: {
              frame: { type: "integer", minimum: 0 },
              op: {
                type: "string",
                enum: ["equal", "not_equal", "greater", "greater_or_equal", "less", "less_or_equal"],
              },
              value: { type: "number" },
              previous: { type: "boolean" },
              domain: { type: "string" },
              size: { type: "integer", enum: [1, 2, 4] },
              big_endian: { type: "boolean" },
            },
            required: ["op"],
            additionalProperties: false,
          },
        },
      },
      required: ["action"],
      additionalProperties: false,
    },
    options: {
      namespace: "chimera",
      codemode: { pinned: false, description: "Chimera: narrow memory down to the value you want, in one call." },
    },
    async execute(rawInput, context) {
      const input = rawInput as SearchTool;
      const sessionID = String(context.sessionID);
      const { client } = await machineOf(sessions, sessionID);
      if (input.action !== "results" && input.action !== "undo") {
        await guard.edit(sessionID, "chimera_search", { action: input.action });
      }

      if (input.action === "start") {
        if (!input.domain) throw new Error("chimera_search start needs a domain from list_memory.");
        const started = await client.callJson("search_start", {
          domain: input.domain,
          ...(input.size !== undefined ? { size: input.size } : {}),
          ...(input.big_endian !== undefined ? { big_endian: input.big_endian } : {}),
        });
        return {
          output: started,
          content: answer(`search started over ${input.domain}, ${input.size ?? 1}-byte values: ${describeCount(started)}`),
        };
      }

      if (input.action === "filter") {
        if (!input.op) throw new Error("chimera_search filter needs an op.");
        const filtered = await filter(client, {
          op: input.op,
          ...(input.value !== undefined ? { value: input.value } : {}),
          ...(input.previous !== undefined ? { previous: input.previous } : {}),
        });
        return {
          output: filtered.json,
          content: answer(`after ${input.op}${input.value !== undefined ? ` ${input.value}` : ""}: ${describeCount(filtered.json)}`),
        };
      }

      if (input.action === "results") {
        const results = await client.callJson<{ candidates?: unknown; values?: unknown[] }>("search_results", {
          limit: clamp(input.limit, 1, 500, 20),
        });
        return { output: results, content: answer(renderResults(results)) };
      }

      if (input.action === "undo") {
        const undone = await client.callJson("search_undo");
        return {
          output: undone,
          content: answer(`undid the last filter: ${describeCount(undone)}`),
        };
      }

      const steps = input.steps ?? [];
      if (steps.length === 0) throw new Error("chimera_search steps needs at least one step.");

      // Base runs the rounds in the engine, reaching each step's frame first.
      // The fork has no such call, so the same rounds are made here.
      if (hasTool(client, "search_steps") && steps.every((step) => step.frame !== undefined)) {
        const run = await client.callJson<{ steps?: unknown[]; stopped_at?: number; error?: string }>(
          "search_steps",
          { steps },
        );
        return {
          output: run,
          content: answer(
            `search steps: ${(run.steps ?? []).map((step) => describeCount(step)).join(", ")}` +
              (run.error ? `\nstopped: ${run.error}` : ""),
          ),
        };
      }

      const counts: { step: number; frame?: number; left: unknown }[] = [];
      for (let index = 0; index < steps.length; index += 1) {
        const step = steps[index]!;
        if (step.frame !== undefined) await client.callJson("seek", { frame: step.frame });
        const result = await filter(client, {
          op: step.op,
          ...(step.value !== undefined ? { value: step.value } : {}),
          ...(step.previous !== undefined ? { previous: step.previous } : {}),
        });
        counts.push({ step: index + 1, frame: step.frame, left: result.json });
        if (result.remaining === 0) break;
      }
      return {
        output: counts,
        content: answer(
          `search steps:\n${counts
            .map((entry) => `  ${entry.step}. frame ${entry.frame ?? "-"}: ${describeCount(entry.left)}`)
            .join("\n")}`,
        ),
      };
    },
  };
}

async function filter(
  client: ChimeraClient,
  step: { op: string; value?: number; previous?: boolean },
): Promise<{ json: Record<string, unknown>; remaining: number | undefined }> {
  const args: Record<string, unknown> = { op: step.op };
  if (step.value !== undefined) args.value = step.value;
  // Base also takes 'previous' by name; the fork compares with the remembered
  // value when no value is given. Sending it only where it exists keeps the
  // same call working on both.
  if (step.previous !== undefined && hasParam(client, "search_filter", "previous")) {
    args.previous = step.previous;
  }
  const json = await client.callJson<Record<string, unknown>>("search_filter", args);
  const remaining =
    typeof json.candidates === "number"
      ? json.candidates
      : typeof json.remaining === "number"
        ? json.remaining
        : typeof json.count === "number"
          ? json.count
          : undefined;
  return { json, remaining };
}

function describeCount(value: unknown): string {
  if (!value || typeof value !== "object") return showValue(value);
  const record = value as Record<string, unknown>;
  const count = record.candidates ?? record.remaining ?? record.count ?? record.left;
  const kept = record.kept ?? record.steps;
  if (typeof count === "number") return `${count} candidate${count === 1 ? "" : "s"}`;
  if (typeof kept === "number") return `${kept} candidates`;
  return JSON.stringify(value).slice(0, 160);
}

function renderResults(results: { candidates?: unknown; values?: unknown[] }): string {
  const values = Array.isArray(results.values) ? results.values : Array.isArray(results.candidates) ? results.candidates : [];
  const head = describeCount(results);
  if (values.length === 0) return head;
  const lines = values.slice(0, 20).map((entry) => {
    if (entry && typeof entry === "object") {
      const record = entry as Record<string, unknown>;
      return `  ${showValue(record.address)}: ${showValue(record.value)}${record.previous !== undefined ? ` (was ${showValue(record.previous)})` : ""}`;
    }
    return `  ${showValue(entry)}`;
  });
  return `${head}\n${lines.join("\n")}`;
}
