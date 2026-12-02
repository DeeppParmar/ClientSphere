import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { registerCrmSuite } from './suite.js';

registerCrmSuite({
  describe,
  it,
  beforeAll,
  afterAll,
  expect: (actual: any) => ({
    toBe: (e: any) => expect(actual).toBe(e),
    notToBe: (e: any) => expect(actual).not.toBe(e),
    toBeTruthy: () => expect(actual).toBeTruthy(),
    toBeGreaterThan: (n: number) => expect(actual).toBeGreaterThan(n),
    toHaveLength: (n: number) => expect(actual).toHaveLength(n),
    toEqual: (e: any) => expect(actual).toEqual(e),
    toMatch: (re: RegExp) => expect(actual).toMatch(re),
  }),
});
