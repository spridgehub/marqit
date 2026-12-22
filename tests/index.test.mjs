import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const html = readFileSync(new URL("../index.html", import.meta.url), "utf8");
const src = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).join("\n");
const lines = src.split("\n");
const TOP = /^(async function |function |const |let |\/\*|\$\(|window\.|document\.)/;
function grab(name) {
  const start = lines.findIndex(l => new RegExp(`^(async function |function )${name}\\(|^(const|let) (.*[ ,])?${name}=`).test(l));
  assert.ok(start >= 0, `could not find ${name} in index.html`);
  let end = start + 1;
  while (end < lines.length && !TOP.test(lines[end])) end++;
  return lines.slice(start, end).join("\n");
}
function load() {
  const ctx = { console };
  vm.createContext(ctx);
  const names = ["h", "INDEX_WEIGHTS", "INDEX_LABELS", "OPTION_RULES", "COLOUR_RULES", "clampScore",
    "findColour", "carFacts", "assessCar", "buildCarIndexes", "indexHtml"];
  vm.runInContext(names.map(grab).join("\n"), ctx);
  return ctx;
}
const car = o => ({ name: "Porsche 911 GT3", sector: "Porsche 911 GT3", year: 2020, mileage: 30000, notes: "", ...o });
const assess = (ctx, c, peers = [c]) => ctx.assessCar(c, peers, "2026-12-21");

test("mileage is assessed against age-based expectation", () => {
  const ctx = load();
  const low = assess(ctx, car({ year: 2010, mileage: 30000 }));
  const typical = assess(ctx, car({ year: 2010, mileage: 120000 }));
  const high = assess(ctx, car({ year: 2010, mileage: 240000 }));
  assert.equal(typical.components.mileage.score, 75);
  assert.match(typical.components.mileage.detail, /120,000 mi expected at 16 years/);
  assert.ok(low.components.mileage.score > typical.components.mileage.score);
  assert.ok(typical.components.mileage.score > high.components.mileage.score);
  assert.ok(low.highlights.includes("Low mileage for age"));
});

test("history and keepers reward documented, low-ownership cars", () => {
  const ctx = load();
  const good = assess(ctx, car({ owners: 1, service_history: "Full main dealer service history" }));
  const poor = assess(ctx, car({ owners: 6, service_history: "No service history" }));
  assert.equal(good.components.service.score, 100);
  assert.equal(good.components.owners.score, 100);
  assert.ok(good.highlights.includes("One owner from new"));
  assert.ok(good.score > poor.score);
  assert.equal(ctx.carFacts(car({ notes: "2 former keepers" })).owners, 3);
});

test("valuable options and rare colour combinations are flagged", () => {
  const ctx = load();
  const peers = Array.from({ length: 4 }, () => car({ colour: "Black", interior: "Black", options: [] }));
  const special = car({ colour: "Napier Green", interior: "Cognac", options: ["Paint to Sample", "Front axle lift"] });
  const result = assess(ctx, special, [...peers, special]);
  assert.equal(result.components.options.score, 100);
  assert.ok(result.highlights.includes("In-demand colour: Napier Green"));
  assert.ok(result.highlights.some(x => x.startsWith("Rare colour combination")));
  assert.ok(result.highlights.some(x => x.startsWith("Unusual option: Paint to Sample")));
  assert.ok(result.components.colour.score > assess(ctx, peers[0], peers).components.colour.score);
});

test("missing inputs reduce coverage instead of scoring zero", () => {
  const ctx = load();
  const result = assess(ctx, car({ year: 2020, mileage: 45000 }));
  assert.equal(result.score, 75);
  assert.equal(result.coverage, 30);
  assert.equal(result.components.service, undefined);
  const unrated = assess(ctx, car({ year: null, mileage: null }));
  assert.equal(unrated.score, null);
  assert.equal(unrated.coverage, 0);
});

test("buildCarIndexes uses same-model peers and exposes a sortable score", () => {
  const ctx = load();
  const cars = [car({ owners: 1 }), car({ owners: 5 }), car({ sector: "Ferrari 488 Pista", owners: 3 })];
  ctx.buildCarIndexes(cars, "2026-12-21");
  assert.ok(cars[0].indexN > cars[1].indexN);
  assert.equal(cars[0].indexN, cars[0].index.score);
});

test("card index shows its rating, coverage, evidence and visible flags", () => {
  const ctx = load();
  const peers = Array.from({ length: 4 }, () => car({ colour: "Black", interior: "Black", options: [] }));
  const special = car({ colour: "Napier Green", interior: "Cognac", options: ["Paint to Sample"], owners: 1 });
  special.index = assess(ctx, special, [...peers, special]);
  const html = ctx.indexHtml(special);
  assert.match(html, /Marqit Index/);
  assert.match(html, /<b>\d+<small>\/100/);
  assert.match(html, /% of inputs known/);
  assert.match(html, /In-demand colour: Napier Green/);
  assert.match(html, /Mileage for age/);
  assert.match(html, /One owner from new/);
});
