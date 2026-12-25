/**
 * Callers of this server use 0-100 for completion; Vikunja stores `percent_done` as 0-1.
 */

/** 0-100 from a caller to the 0-1 value Vikunja stores. */
export function toVikunjaPercent(percent: number): number {
  return percent / 100;
}

/** 0-1 from Vikunja to 0-100, rounded so 0.07 reads 7 and not 7.000000000000001. */
export function fromVikunjaPercent(stored: number): number {
  return Math.round(stored * 10000) / 100;
}
