import { beforeEach, describe, expect, it, vi } from 'vitest';

const prismaMock = vi.hoisted(() => ({ meeting: { findMany: vi.fn() } }));
vi.mock('../../utils/prisma.js', () => ({ prisma: prismaMock }));
vi.mock('../operations-notifications.js', () => ({ sendOperationsWhatsApp: vi.fn() }));

import { ensureInstructorCoHostForMeetings } from '../google-meet.js';

describe('ensureInstructorCoHostForMeetings', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.GOOGLE_MEET_CREDENTIALS_JSON;
    delete process.env.GOOGLE_MEET_CREDENTIALS;
  });

  it('does nothing for an empty id list', async () => {
    expect(await ensureInstructorCoHostForMeetings([])).toEqual({ checked: 0, added: 0, skipped: 0, failed: 0 });
    expect(prismaMock.meeting.findMany).not.toHaveBeenCalled();
  });

  it('only looks at non-deleted Google Meet meetings', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([]);
    await ensureInstructorCoHostForMeetings(['m1']);
    expect(prismaMock.meeting.findMany.mock.calls[0][0].where).toEqual({
      id: { in: ['m1'] },
      deletedAt: null,
      videoProvider: 'google_meet',
    });
  });

  it('never throws when credentials are unavailable — reports failures instead', async () => {
    prismaMock.meeting.findMany.mockResolvedValue([
      { id: 'm1', zoomHostEmail: 'inna@hai.tech', zoomMeetingId: 'abc-defg-hij', zoomJoinUrl: null, googleMeetSpaceName: 'spaces/X', instructor: { email: 'sub@x.com' } },
    ]);
    const result = await ensureInstructorCoHostForMeetings(['m1']);
    expect(result.failed).toBe(1);
    expect(result.added).toBe(0);
  });
});
