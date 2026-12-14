// Smoke tests for the pure-ish logic in v2.html: car search, admin date status and the SHA-256 history log.
// Run with: node --test tests/
// The page is one big inline script, so this pulls the named top-level declarations out of it and runs them
// in a sandbox with a tiny fake DOM, rather than loading the whole (login-gated) page.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../v2.html", import.meta.url), "utf8");
const src = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n");
const lines = src.split("\n");

// A top-level declaration runs from its first line to the next line that starts a new top-level statement.
const TOP = /^(async function |function |const |let |\/\*|\$\(|window\.|Marqit\.|document\.)/;
function grab(name) {
  const start = lines.findIndex(l => new RegExp(`^(async function |function )${name}\\(|^(const|let) (.*[ ,])?${name}=`).test(l));
  assert.ok(start >= 0, `could not find ${name} in v2.html`);
  let end = start + 1;
  while (end < lines.length && !TOP.test(lines[end])) end++;
  return lines.slice(start, end).join("\n");
}

function load() {
  const els = new Map();
  const el = () => ({ value: "", checked: false, innerHTML: "", textContent: "", hidden: true, onclick: null, scrollIntoView() {} });
  const ctx = {
    console, crypto: globalThis.crypto, TextEncoder,
    $: s => { if (!els.has(s)) els.set(s, el()); return els.get(s); },
    // stubs for the UI pieces runSearch calls but that aren't under test
    carCard: c => `<card ${c.name}>`, omCardHtml: () => "", matchOffMarket: () => [],
    setMode() {}, setTimeout() {}, openConvertTrackerModal() {}, CURRENT_USER: "tester",
  };
  vm.createContext(ctx);
  const code = ["h", "gbp", "gbpk", "DAY", "BRANDS", "brandOf", "ZERO_HASH", "todayISO", "numOrNull",
    "matchSearchCriteria", "describeSearch", "writeSearchForm", "runSearch", "dateStatus",
    "sha256Hex", "canonicalBlockString", "createBlock", "verifyChain"].map(grab);
  // `S` and `ACTIVE_SEARCH` are page globals; expose them on the sandbox so tests can set and read them.
  vm.runInContext(code.join("\n") + "\nvar S; var ACTIVE_SEARCH=null; this.__get=()=>({S,ACTIVE_SEARCH}); this.__setS=v=>{S=v};", ctx);
  return { ctx, els };
}

const plain = o => JSON.parse(JSON.stringify(o)); // sandbox objects have another realm's prototype
const car = (o) => ({ name: "Porsche 911 GT3", sector: "Porsche 911 GT3", live: true, price: 150000, mileage: 9000, year: 2019, listed: "2026-12-10", notes: "", seller: "Romans", location: "Surrey", ...o });

test("runSearch filters by keyword, model, price, miles and sold flag", () => {
  const { ctx, els } = load();
  ctx.__setS({ today: "2026-12-13", cars: [
    car({ name: "Porsche 911 GT3 RS manual", price: 250000 }),
    car({ name: "Porsche 911 GT3 Touring", price: 140000, mileage: 30000 }),
    car({ name: "Porsche 911 GT3 sold one", live: false }),
    car({ name: "Ferrari 488 Pista", sector: "Ferrari 488 Pista", price: 300000 }),
  ] });

  ctx.runSearch({ q: "gt3", maxPrice: "£200,000" }, false);
  assert.equal(els.get("#srTitle").textContent, "1 match found");
  assert.match(els.get("#srGrid").innerHTML, /Touring/);
  assert.equal(els.get("#searchResults").hidden, false);
  assert.equal(els.get("#sfPrice").value, 200000, "form is written back with the parsed number");

  ctx.runSearch({ sector: "Porsche 911 GT3", maxMiles: 10000, includeSold: true }, false);
  assert.equal(els.get("#srTitle").textContent, "2 matches found");
  assert.match(els.get("#srKick").textContent, /incl\. sold/);

  ctx.runSearch({ q: "nothing-like-this" }, false);
  assert.equal(els.get("#srTitle").textContent, "0 matches found");
  assert.match(els.get("#srGrid").innerHTML, /srEmptyTrack/);

  ctx.runSearch({}, false);
  assert.equal(els.get("#searchResults").hidden, true, "empty criteria hides results");
  assert.equal(ctx.__get().ACTIVE_SEARCH, null);
});

test("dateStatus buckets due dates", () => {
  const { ctx } = load();
  ctx.__setS({ today: "2026-12-13", cars: [] });
  assert.equal(ctx.dateStatus(null, false).state, "missing");
  assert.equal(ctx.dateStatus("2026-12-01", true).state, "exempt");
  assert.deepEqual(plain(ctx.dateStatus("2026-12-10", false)), { state: "overdue", label: "Overdue 3d", days: -3 });
  assert.equal(ctx.dateStatus("2026-12-13", false).label, "Due today");
  assert.equal(ctx.dateStatus("2027-01-12", false).state, "soon");      // 30 days
  assert.equal(ctx.dateStatus("2027-01-13", false).state, "upcoming");  // 31 days
  assert.equal(ctx.dateStatus("2027-06-01", false).state, "ok");
});

test("verifyChain accepts a good log and flags edits, reordering and empty logs", async () => {
  const { ctx } = load();
  const b0 = await ctx.createBlock(null, "GENESIS", "Registered", { mileage: 1000 });
  const b1 = await ctx.createBlock(b0, "SERVICE", "Annual service", { mileage: 4000 });
  const b2 = await ctx.createBlock(b1, "MOT", "MOT pass", { mileage: 5000 });
  const ok = await ctx.verifyChain([b0, b1, b2]);
  assert.equal(ok.valid, true);
  assert.equal(ok.count, 3);
  assert.equal(ok.tipHash, b2.hash);

  const edited = structuredClone([b0, b1, b2]);
  edited[1].data.mileage = 400;               // roll back the odometer without re-hashing
  assert.deepEqual(plain(await ctx.verifyChain(edited)), { valid: false, count: 3, tipHash: b2.hash, brokenAt: 1 });

  assert.equal((await ctx.verifyChain([b0, b2])).brokenAt, 1, "missing block breaks the prevHash link");
  assert.equal((await ctx.verifyChain([])).valid, false);
});
