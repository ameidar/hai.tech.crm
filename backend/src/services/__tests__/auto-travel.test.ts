import { describe, it, expect } from 'vitest';
import { computeAutoTravel, hasManualTravel, isTravelEligibleActivity } from '../auto-travel.js';

const day = (s: string) => new Date(`${s}T00:00:00.000Z`);
const t = (hhmm: string) => new Date(`1970-01-01T${hhmm}:00.000Z`);
const m = (overrides: Record<string, unknown>) => ({
  id: 'm1', cycleId: 'c1', instructorId: 'tom', cycleInstructorId: 'tom', scheduledDate: day('2026-12-06'),
  startTime: t('10:00'), activityType: 'frontal', isOnline: false, travelPerDay: 50, hasManualTravel: false,
  ...overrides,
});

describe('computeAutoTravel', () => {
  it('pays once per cycle per day, on the earliest meeting', () => {
    const result = computeAutoTravel([m({ id: 'a' }), m({ id: 'b', startTime: t('08:00') })]);
    expect(result).toEqual(new Map([['b', 50]]));
  });

  it('counts each cycle separately with its own amount', () => {
    const result = computeAutoTravel([
      m({ id: 'a', cycleId: 'beer-sheva', travelPerDay: 120 }),
      m({ id: 'b', cycleId: 'near-home', travelPerDay: null }),
    ]);
    expect(result).toEqual(new Map([['a', 120]]));
  });

  it('gives nothing to a substitute', () => {
    expect(computeAutoTravel([m({ instructorId: 'or' })]).size).toBe(0);
  });

  it('skips online meetings, online cycles, private lessons and zero amounts', () => {
    expect(computeAutoTravel([m({ activityType: 'online' })]).size).toBe(0);
    expect(computeAutoTravel([m({ isOnline: true })]).size).toBe(0);
    expect(computeAutoTravel([m({ activityType: 'private_lesson' })]).size).toBe(0);
    expect(computeAutoTravel([m({ travelPerDay: { toString: () => '0.00' } })]).size).toBe(0);
  });

  it('skips the cycle-day when any of its meetings has manual travel', () => {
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
