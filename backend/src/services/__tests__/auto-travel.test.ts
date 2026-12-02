import { describe, it, expect } from 'vitest';
import { computeAutoTravel, hasManualTravel, isTravelEligibleActivity } from '../auto-travel.js';

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const t = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const m = (overrides: Record<string, unknown>) => ({
  id: 'm1', instructorId: 'tom', scheduledDate: day('2026-12-06'), startTime: t('10:00'),
  activityType: 'frontal', isOnline: false, dailyTravel: 50, hasManualTravel: false,
  ...overrides,
});

describe('computeAutoTravel', () => {
  it('follows the instructor actually assigned (instructor swap)', () => {
    const result = computeAutoTravel([
      m({ id: 'a', instructorId: 'or', dailyTravel: 100 }),
      m({ id: 'b', instructorId: 'hadar', dailyTravel: 50, startTime: t('12:00') }),
    ]);
    expect(result).toEqual(new Map([['a', 100], ['b', 50]]));
  });

  it('counts a mixed day (online + frontal) once, on the frontal meeting', () => {
    const result = computeAutoTravel([
      m({ id: 'a', activityType: 'online', startTime: t('08:00') }),
      m({ id: 'b' }),
    ]);
    expect(result).toEqual(new Map([['b', 50]]));
  });

  it('skips online cycles, private lessons and zero amounts', () => {
    expect(computeAutoTravel([m({ isOnline: true })]).size).toBe(0);
    expect(computeAutoTravel([m({ activityType: 'private_lesson' })]).size).toBe(0);
    expect(computeAutoTravel([m({ dailyTravel: null })]).size).toBe(0);
    expect(computeAutoTravel([m({ dailyTravel: { toString: () => '0.00' } })]).size).toBe(0);
  });

  it('skips the whole day when any meeting has manual travel', () => {
    expect(computeAutoTravel([m({ id: 'a', hasManualTravel: true }), m({ id: 'b' })]).size).toBe(0);
  });

  it('defaults a missing activity type to frontal', () => {
    expect(isTravelEligibleActivity(null)).toBe(true);
  });
});

describe('hasManualTravel', () => {
  it('detects approved travel/taxi rows only', () => {
    expect(hasManualTravel([{ type: 'taxi', status: 'approved' }])).toBe(true);
    expect(hasManualTravel([{ type: 'travel', status: 'rejected' }])).toBe(false);
    expect(hasManualTravel([{ type: 'materials', status: 'approved' }])).toBe(false);
    expect(hasManualTravel(undefined)).toBe(false);
  });
});
