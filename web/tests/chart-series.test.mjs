import test from "node:test";
import assert from "node:assert/strict";
import { ms, prepare, valueAt } from "../src/lib/chart-series.ts";

const hour = 3600000;
const at = (h) => new Date(Date.UTC(2026, 11, 11, h)).toISOString();

test("a sparse pool shows gaps, keeps isolated candles and never quotes a missing hour", () => {
  const points = [
    [at(1), 1],
    [at(2), 2],
    [at(4), 4],
    [at(7), 7],
    [at(8), 8],
  ];
  const runs = prepare(points, null, false, hour);
  assert.deepEqual(
    runs.map((run) => run.map((p) => p.v)),
    [[1, 2], [4], [7, 8]],
  );
  assert.equal(valueAt(runs, ms(at(3)), false), null);
  assert.equal(valueAt(runs, ms(at(4)), false), 4);
  assert.equal(prepare(points, null, false).length, 1);
});

test("missing observations split the line and a step follows the selected run", () => {
  const points = [
    [at(1), 1],
    [at(2), null],
    [at(3), 3],
    [at(4), 4],
    [at(5), 5],
  ];
  const runs = prepare(points, null, true);
  assert.equal(valueAt(runs, ms(at(3)), true), 3);
  assert.equal(valueAt(runs, ms(at(4)) + 100, true), 4);
  assert.equal(valueAt(runs, ms(at(2)), true), null);
  assert.equal(valueAt(runs, ms(at(6)), true), 5);
  assert.equal(valueAt(runs, ms(at(6)), false), null);
  assert.deepEqual(
    prepare(points, ms(at(4)), true)[0].map((p) => p.v),
    [4, 5],
  );
  assert.deepEqual(
    prepare(points, ms(at(4)) - 250, true)[0].map((p) => p.v),
    [3, 4, 5],
  );
});
