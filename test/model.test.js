import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createModel } from '../src/model/stuckModel.js';

const model = createModel(JSON.parse(readFileSync(new URL('../src/model/stuck-model.json', import.meta.url))));
const fixtures = JSON.parse(readFileSync(new URL('./fixtures/model-parity.json', import.meta.url)));

test('JavaScript model matches the Python XGBoost model on 300 real issues', () => {
  const diffs = fixtures.map((fx) => Math.abs(model.predict(fx).probability - fx.p));
  const exact = diffs.filter((d) => d < 1e-4).length;
  // A feature that lands exactly on a split threshold can round differently
  // between float64 JavaScript and float32 XGBoost; allow 1% of such cases.
  assert.ok(exact >= fixtures.length * 0.99, `${exact} of ${fixtures.length} match`);
  assert.ok(Math.max(...diffs) < 0.03, `largest difference ${Math.max(...diffs)}`);
});

test('prediction has a level and readable drivers', () => {
  const r = model.predict({
    summary: 'Flaky test in streaming join causes intermittent NullPointerException',
    description: 'java.lang.NullPointerException\n  at org.apache.spark.sql.Foo.bar(Foo.scala:10)\n{code}\nval x = 1\n{code}',
    priority: 'Major',
  });
  assert.ok(r.probability > 0 && r.probability < 1);
  assert.ok(['Low', 'Medium', 'High'].includes(r.level));
  assert.ok(r.drivers.length <= 3);
  r.drivers.forEach((d) => assert.equal(typeof d, 'string'));
});
