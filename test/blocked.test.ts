/**
 * TASVideos.org is off limits to the plugin, so the check that refuses a call
 * has to see the site however a model names it: in a URL, in a query, nested.
 */

import assert from "node:assert/strict";
import { test } from "node:test";

import { tasvideosHit } from "../src/blocked.ts";

test("a URL to the site is found, whatever the scheme or subdomain", () => {
  for (const url of [
    "https://tasvideos.org/1M",
    "http://www.tasvideos.org/",
    "tasvideos.org/api/published",
    "https://TASVideos.org/Forum",
    "mirror.tasvideos.org/x",
  ]) {
    assert.ok(tasvideosHit(url), url);
  }
});

test("a nested argument is found, and the answer quotes it", () => {
  const hit = tasvideosHit({ calls: [{ url: "https://tasvideos.org/1234M", note: "route" }] });
  assert.match(String(hit), /tasvideos\.org/);
});

test("a code string that names the site is found", () => {
  assert.ok(tasvideosHit({ code: 'await fetch("https://tasvideos.org/x")' }));
});

test("an ordinary call is left alone", () => {
  assert.equal(
    tasvideosHit({ action: "open_game", core: "Gambatte", game: "C:/Users/admin/Documents/Roms/GBC/Rayman.gbc" }),
    undefined,
  );
  assert.equal(tasvideosHit("check taskvideos.org later"), undefined);
});
