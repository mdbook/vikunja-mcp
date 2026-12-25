/**
 * Date validation must do a bounded amount of regex work, whatever the input.
 * This counts regex runs instead of measuring time, so a busy machine cannot
 * change the result.
 */

import { afterEach, describe, it, expect, jest } from '@jest/globals';
import { validateCondition } from '../../src/utils/filters';
import type { FilterCondition } from '../../src/types/filters';

/** Longest date value the validator hands to a regex. */
const MAX_CHECKED_LENGTH = 50;
/** Repeated-character check, 8 rejection patterns, quick check, ISO test and match, 1 spare. */
const MAX_REGEX_RUNS = 13;

function validateDate(value: string): { errors: string[]; regexRuns: number } {
  const condition: FilterCondition = { field: 'dueDate', operator: '<', value };
  // RegExp.prototype.test and String.prototype.match both go through exec
  const exec = jest.spyOn(RegExp.prototype, 'exec');
  try {
    const errors = validateCondition(condition);
    return { errors, regexRuns: exec.mock.calls.filter(([input]) => input === value).length };
  } finally {
    exec.mockRestore();
  }
}

describe('ReDoS protection', () => {
  afterEach(() => {
    jest.restoreAllMocks();
  });

  it.each([
    'now' + 'x'.repeat(100),
    'now' + 'x'.repeat(100_000),
    'now' + '+'.repeat(50) + '1'.repeat(50) + 'd',
    'now/' + 'd'.repeat(100),
    '2023' + '-'.repeat(100) + '01-01',
  ])('rejects over-long value %# without running a regex on it', (value) => {
    expect(value.length).toBeGreaterThan(MAX_CHECKED_LENGTH);
    const { errors, regexRuns } = validateDate(value);
    expect(errors).toEqual([expect.stringContaining('valid date value')]);
    expect(regexRuns).toBe(0);
  });

  it.each([
    'now' + 'x'.repeat(10),
    'now' + 'x'.repeat(47),
    'now' + '+'.repeat(20) + 'x'.repeat(20),
    'now' + '12'.repeat(20) + 'invalid',
    'now/' + 'xy'.repeat(23),
    'invaliddate',
  ])('rejects %s with bounded regex work', (value) => {
    const { errors, regexRuns } = validateDate(value);
    expect(errors).toEqual([expect.stringContaining('valid date value')]);
    expect(regexRuns).toBeGreaterThan(0);
    expect(regexRuns).toBeLessThanOrEqual(MAX_REGEX_RUNS);
  });

  it.each(['now', 'now+7d', 'now-30d', 'now/w', '2023-12-25', '2024-02-29'])(
    'accepts %s with bounded regex work',
    (value) => {
      const { errors, regexRuns } = validateDate(value);
      expect(errors).toEqual([]);
      expect(regexRuns).toBeGreaterThan(0);
      expect(regexRuns).toBeLessThanOrEqual(MAX_REGEX_RUNS);
    },
  );
});
