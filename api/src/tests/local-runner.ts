import assert from 'node:assert/strict';
import { registerCrmSuite } from './suite.js';

const beforeHooks: Array<() => Promise<void>> = [];
const afterHooks: Array<() => Promise<void>> = [];
const tests: Array<{ name: string; fn: () => Promise<void> }> = [];

registerCrmSuite({
  describe: (_name, fn) => fn(),
  it: (name, fn) => tests.push({ name, fn }),
  beforeAll: (fn) => beforeHooks.push(fn),
  afterAll: (fn) => afterHooks.push(fn),
  expect: (actual: any) => ({
    toBe: (expected: any) => assert.strictEqual(actual, expected),
    notToBe: (expected: any) => assert.notStrictEqual(actual, expected),
    toBeTruthy: () => assert.ok(actual),
    toBeGreaterThan: (n: number) => assert.ok(actual > n, `Expected ${actual} > ${n}`),
    toHaveLength: (n: number) => assert.strictEqual(actual.length, n),
    toEqual: (expected: any) => assert.deepStrictEqual(actual, expected),
    toMatch: (re: RegExp) => assert.match(String(actual), re),
  }),
});

async function main() {
  for (const h of beforeHooks) await h();
  let failed = 0;
  for (const t of tests) {
    try {
      await t.fn();
      console.log(`PASS: ${t.name}`);
    } catch (err) {
      failed++;
      console.error(`FAIL: ${t.name}`, err);
    }
  }
  for (const h of afterHooks) await h();
  console.log(`\nAPI Integration Summary: ${tests.length - failed}/${tests.length} passed`);
  if (failed > 0) process.exit(1);
}

main();
