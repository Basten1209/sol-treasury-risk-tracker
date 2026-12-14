import assert from "node:assert/strict";
import test from "node:test";
import sample from "../src/app/brief/2026-12-11.json" with { type: "json" };
import { completeGrid, briefUrl, coverageAt, isSessionDate, readMove } from "../src/lib/brief.ts";
import { readGrid } from "../src/lib/outlook.ts";

const company = (ticker) => sample.companies.find((c) => c.ticker === ticker);

test("the recorded close and 20% shock reproduce the published grid", () => {
  const { sol, companies } = sample;
  assert.equal(sol.toFixed(2), "56.03");
  for (const row of companies) {
    for (const { move, px } of row.grid) assert.ok(Math.abs(readGrid(row.grid, move) - px) < 1e-10);
    assert.ok(Math.abs(readGrid(row.grid, 0) - row.close) < 1e-10);
  }
  const dfdv = company("DFDV");
  assert.equal(coverageAt(dfdv, sol, false).cover.toFixed(2), "49.28");
  assert.equal((coverageAt(dfdv, sol * 0.8, false).gap / 1e6).toFixed(1), "-11.6");
  assert.equal(readGrid(dfdv.grid, -0.2).toFixed(2), "1.44");
});

test("locked tokens change coverage without modifying the forecast inputs", () => {
  const price = sample.sol * 0.8;
  const upxi = company("UPXI");
  const original = structuredClone(upxi);
  const all = coverageAt(upxi, price, false);
  const unlocked = coverageAt(upxi, price, true);
  assert.equal(all.units, 2348519);
  assert.equal(Math.round(unlocked.units), 2348519 - 714833);
  assert.equal(all.cover.toFixed(2), "91.23");
  assert.equal(unlocked.cover.toFixed(2), "131.15");
  assert.equal((all.gap / 1e6).toFixed(1), "-109.0");
  assert.equal((unlocked.gap / 1e6).toFixed(1), "-141.0");
  assert.deepEqual(upxi, original);
  const dfdv = company("DFDV");
  assert.deepEqual(coverageAt(dfdv, price, false), coverageAt(dfdv, price, true));
});

test("distinguish net cash, missing inputs, zero free units and exact cover", () => {
  const c = { ...company("UPXI"), holdings: 100, netClaims: 500, lockedShare: 1 };
  assert.deepEqual(coverageAt(c, 5, false), { units: 100, gap: 0, cover: 5, netCash: false });
  assert.deepEqual(coverageAt(c, 5, true), { units: 0, gap: -500, cover: null, netCash: false });
  assert.equal(coverageAt({ ...c, holdings: null }, 5, false), null);
  assert.equal(coverageAt({ ...c, netClaims: null }, 5, false), null);
  assert.equal(coverageAt({ ...c, lockedShare: 1.4 }, 5, true), null);
  assert.deepEqual(coverageAt({ ...c, netClaims: -20 }, 5, true), { units: 0, gap: 20, cover: null, netCash: true });
});

test("date, shock and lock setting round trip and malformed values cannot extrapolate", () => {
  for (let move = -40; move <= 40; move++) {
    const url = new URL(briefUrl(sample.date, move, true), "https://example.com");
    assert.equal(readMove(url.searchParams.get("move")), move);
    assert.equal(url.searchParams.get("date"), sample.date);
    assert.equal(url.searchParams.get("exclude"), "1");
  }
  assert.equal(briefUrl(sample.date, 0), "/brief?date=2026-12-11&move=0");
  for (const bad of [null, "", "100", "-41", "3.5", "Infinity", "0x10", "1e1", "10%"]) assert.equal(readMove(bad), -20);
  assert.ok(isSessionDate("2024-02-29"));
  for (const bad of ["2026-02-29", "2026-13-19", "2026-12-11 00:00", ""]) assert.equal(isSessionDate(bad), false);
});

test("incomplete, duplicate or invalid scenarios never create a publishable brief", () => {
  const { grid } = company("UPXI");
  assert.ok(completeGrid(grid));
  for (const bad of [null, [], grid.slice(1), grid.slice(0, -1), grid.toSpliced(2, 1), grid.toSpliced(1, 1, grid[0])])
    assert.equal(completeGrid(bad), false);
  for (const px of [0, -2, NaN, Infinity, null]) {
    assert.equal(completeGrid(grid.toSpliced(1, 1, { ...grid[1], px })), false);
    assert.equal(coverageAt(company("DFDV"), px, true), null);
  }
  for (const key of ["holdings", "netClaims", "lockedShare"]) {
    assert.equal(coverageAt({ ...company("UPXI"), [key]: NaN }, 44, true), null);
  }
});
