import crypto from 'crypto';
import fs from 'fs';
import https from 'https';
import path from 'path';
import { prisma } from '../utils/prisma.js';
import { sendOperationsWhatsApp } from './operations-notifications.js';

const DEFAULT_HOSTS = ['ami@hai.tech', 'inna@hai.tech', 'hila@hai.tech', 'info@hai.tech'];
const DEFAULT_BUFFER_BEFORE_MINUTES = 10;
const DEFAULT_TIMEZONE = 'Asia/Jerusalem';
const DEFAULT_SEARCH_STEP_MINUTES = 15;
const DEFAULT_SEARCH_UNTIL_HOUR = 21;
const DEFAULT_ACCESS_TYPE = 'OPEN';
const DEFAULT_ARTIFACT_LOOKBACK_DAYS = 14;
const DEFAULT_ARTIFACT_READY_DELAY_MINUTES = 30;
const DEFAULT_ARTIFACT_ALERT_DELAY_MINUTES = 60;

const SCOPES = [
  'https://www.googleapis.com/auth/calendar',
  'https://www.googleapis.com/auth/meetings.space.created',
  'https://www.googleapis.com/auth/meetings.space.settings',
];

interface GoogleServiceAccountCredentials {
  client_email: string;
  private_key: string;
  token_uri: string;
  client_id?: string;
}

interface GoogleMeetSpace {
  name?: string;
  meetingUri: string;
  meetingCode: string;
  config?: {
    accessType?: string;
    moderation?: string;
    entryPointAccess?: string;
    artifactConfig?: {
      recordingConfig?: { autoRecordingGeneration?: string };
      transcriptionConfig?: { autoTranscriptionGeneration?: string };
      smartNotesConfig?: { autoSmartNotesGeneration?: string };
    };
  };
}

interface CalendarEvent {
  id: string;
  htmlLink?: string;
}

interface ConferenceRecord {
  name: string;
  startTime?: string;
  endTime?: string;
  space?: string;
}

interface Recording {
  name?: string;
  state?: string;
  startTime?: string;
  endTime?: string;
  driveDestination?: {
    exportUri?: string;
    file?: string;
  };
}

interface Transcript {
  name?: string;
  state?: string;
  startTime?: string;
  endTime?: string;
  docsDestination?: {
    exportUri?: string;
    document?: string;
  };
}

type DateLike = Date | string | null | undefined;
type GoogleMeetArtifactConfig = NonNullable<GoogleMeetSpace['config']>['artifactConfig'];

export interface GoogleMeetVideoMeeting {
  provider: 'google_meet';
  id: string;
  joinUrl: string;
  startUrl?: string | null;
  password?: string | null;
  hostKey?: string | null;
  hostEmail: string;
  spaceName?: string | null;
  calendarEventId?: string | null;
  calendarEventUrl?: string | null;
  coHost?: unknown;
  events?: Array<{ meetingId?: string; calendarEventId: string; calendarEventUrl?: string | null }>;
}

interface CreateGoogleMeetParams {
  topic: string;
  lessonStart: Date;
  durationMinutes: number;
  instructorEmail?: string | null;
  record?: boolean;
  transcript?: boolean;
  smartNotes?: boolean;
}

interface CreateGoogleMeetSeriesParams {
  topic: string;
  occurrences: Array<{
    meetingId?: string;
    lessonStart: Date;
    durationMinutes: number;
  }>;
  instructorEmail?: string | null;
  record?: boolean;
  transcript?: boolean;
  smartNotes?: boolean;
}

function configuredHosts(): string[] {
  return (process.env.GOOGLE_MEET_HOSTS || DEFAULT_HOSTS.join(','))
    .split(',')
    .map((host) => host.trim())
    .filter(Boolean);
}

function credentialsPath(): string {
  return process.env.GOOGLE_MEET_CREDENTIALS || path.resolve(process.cwd(), '../credentials/haitech-meet-automation.json');
}

function readCredentials(): GoogleServiceAccountCredentials {
  if (process.env.GOOGLE_MEET_CREDENTIALS_JSON) {
    return JSON.parse(process.env.GOOGLE_MEET_CREDENTIALS_JSON) as GoogleServiceAccountCredentials;
  }
  return JSON.parse(fs.readFileSync(credentialsPath(), 'utf8')) as GoogleServiceAccountCredentials;
}

function base64Url(value: string | Buffer): string {
  return Buffer.from(value).toString('base64').replace(/=/g, '').replace(/\+/g, '-').replace(/\//g, '_');
}

function signJwt(credentials: GoogleServiceAccountCredentials, subject: string): string {
  const nowSeconds = Math.floor(Date.now() / 1000);
  const header = { alg: 'RS256', typ: 'JWT' };
  const claim = {
    iss: credentials.client_email,
    scope: SCOPES.join(' '),
    aud: credentials.token_uri,
    exp: nowSeconds + 3600,
    iat: nowSeconds,
    sub: subject,
  };
  const unsigned = `${base64Url(JSON.stringify(header))}.${base64Url(JSON.stringify(claim))}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(credentials.private_key);
  return `${unsigned}.${base64Url(signature)}`;
}

function requestJson<T>(url: string, options: { method?: string; headers?: Record<string, string> } = {}, body?: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const parsed = new URL(url);
    const req = https.request(
      {
        hostname: parsed.hostname,
        path: `${parsed.pathname}${parsed.search}`,
        method: options.method || 'GET',
        headers: options.headers || {},
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          let json: unknown = {};
          if (text) {
            try {
              json = JSON.parse(text);
            } catch (error) {
              reject(new Error(`Non-JSON response ${res.statusCode}: ${text}`));
              return;
            }
          }
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            const apiError = json as { error?: { message?: string } };
            const error = new Error(apiError.error?.message || text || `HTTP ${res.statusCode}`) as Error & { statusCode?: number };
            error.statusCode = res.statusCode;
            reject(error);
            return;
          }
          resolve(json as T);
        });
      }
    );
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

async function getAccessToken(credentials: GoogleServiceAccountCredentials, subject: string): Promise<string> {
  const assertion = signJwt(credentials, subject);
  const body = new URLSearchParams({
    grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
    assertion,
  }).toString();
  const response = await requestJson<{ access_token: string }>(
    credentials.token_uri,
    {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Content-Length': String(Buffer.byteLength(body)),
      },
    },
    body
  );
  return response.access_token;
}

function isNotFoundError(error: unknown): boolean {
  const statusCode = (error as { statusCode?: number } | null)?.statusCode;
  return statusCode === 404 || statusCode === 410;
}

function addMinutes(date: Date, minutes: number): Date {
  return new Date(date.getTime() + minutes * 60_000);
}

function calendarStart(lessonStart: Date): Date {
  return addMinutes(lessonStart, -DEFAULT_BUFFER_BEFORE_MINUTES);
}

function lessonEnd(lessonStart: Date, durationMinutes: number): Date {
  return addMinutes(lessonStart, durationMinutes);
}

function dateInput(date: Date): string {
  return date.toISOString().split('T')[0];
}

function timeInput(time: Date): string {
  return `${time.getUTCHours().toString().padStart(2, '0')}:${time.getUTCMinutes().toString().padStart(2, '0')}`;
}

function israelOffset(date: Date): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: DEFAULT_TIMEZONE,
    timeZoneName: 'longOffset',
  }).formatToParts(date);
  return parts.find((part) => part.type === 'timeZoneName')?.value.replace('GMT', '') || '+02:00';
}

function meetingDateTimeFromDateAndTime(date: Date, time: Date): Date {
  const localDate = dateInput(date);
  const localTime = `${timeInput(time)}:00`;
  return new Date(`${localDate}T${localTime}${israelOffset(new Date(`${localDate}T${localTime}`))}`);
}

function candidateStarts(start: Date): Date[] {
  const starts: Date[] = [];
  const current = new Date(start);
  const end = new Date(start);
  end.setHours(DEFAULT_SEARCH_UNTIL_HOUR, 0, 0, 0);
  while (current <= end) {
    starts.push(new Date(current));
    current.setMinutes(current.getMinutes() + DEFAULT_SEARCH_STEP_MINUTES);
  }
  return starts;
}

async function freeBusyForHost(
  credentials: GoogleServiceAccountCredentials,
  host: string,
  start: Date,
  durationMinutes: number
): Promise<boolean> {
  const token = await getAccessToken(credentials, host);
  const response = await requestJson<{ calendars?: Record<string, { busy?: unknown[] }> }>(
    'https://www.googleapis.com/calendar/v3/freeBusy',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
    JSON.stringify({
      timeMin: calendarStart(start).toISOString(),
      timeMax: lessonEnd(start, durationMinutes).toISOString(),
      timeZone: DEFAULT_TIMEZONE,
      items: [{ id: host }],
    })
  );
  return (response.calendars?.[host]?.busy || []).length === 0;
}

async function findAvailableHost(credentials: GoogleServiceAccountCredentials, requestedStart: Date, durationMinutes: number) {
  for (const start of candidateStarts(requestedStart)) {
    for (const host of configuredHosts()) {
      if (await freeBusyForHost(credentials, host, start, durationMinutes)) {
        return { host, start };
      }
    }
  }
  return null;
}

async function findAvailableHostForSeries(
  credentials: GoogleServiceAccountCredentials,
  occurrences: Array<{ lessonStart: Date; durationMinutes: number }>
): Promise<string | null> {
  for (const host of configuredHosts()) {
    let available = true;
    for (const occurrence of occurrences) {
      available = await freeBusyForHost(credentials, host, occurrence.lessonStart, occurrence.durationMinutes);
      if (!available) break;
    }
    if (available) return host;
  }
  return null;
}

async function createMeetSpace(
  credentials: GoogleServiceAccountCredentials,
  host: string,
  options: { record?: boolean; transcript?: boolean; smartNotes?: boolean }
): Promise<GoogleMeetSpace> {
  const token = await getAccessToken(credentials, host);
  return requestJson<GoogleMeetSpace>(
    'https://meet.googleapis.com/v2/spaces',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
    JSON.stringify({
      config: {
        accessType: DEFAULT_ACCESS_TYPE,
        entryPointAccess: 'ALL',
        moderation: 'OFF',
        artifactConfig: {
          recordingConfig: { autoRecordingGeneration: options.record === false ? 'OFF' : 'ON' },
          transcriptionConfig: { autoTranscriptionGeneration: options.transcript === false ? 'OFF' : 'ON' },
          smartNotesConfig: { autoSmartNotesGeneration: options.smartNotes ? 'ON' : 'OFF' },
        },
      },
    })
  );
}

async function findExistingMember(token: string, space: string, instructorEmail: string) {
  const list = await requestJson<{ members?: Array<{ name?: string; email?: string }> }>(
    `https://meet.googleapis.com/v2beta/spaces/${encodeURIComponent(space)}/members`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  return (list.members || []).find((item) => item.email?.toLowerCase() === instructorEmail.toLowerCase());
}

async function recreateExistingMemberWithRole(token: string, space: string, instructorEmail: string, role: 'COHOST') {
  const member = await findExistingMember(token, space, instructorEmail);
  if (!member?.name) {
    throw new Error(`Existing member was reported but ${instructorEmail} was not found in members.list`);
  }
  await requestJson(
    `https://meet.googleapis.com/v2beta/${member.name}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  return requestJson(
    `https://meet.googleapis.com/v2beta/spaces/${encodeURIComponent(space)}/members`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
    JSON.stringify({ email: instructorEmail, role })
  );
}

async function addCoHost(credentials: GoogleServiceAccountCredentials, host: string, meetingCode: string, instructorEmail?: string | null) {
  if (!instructorEmail) return null;
  const token = await getAccessToken(credentials, host);
  const candidates = Array.from(new Set([meetingCode, meetingCode.replace(/-/g, '')]));

  try {
    const space = await requestJson<{ name?: string }>(
      `https://meet.googleapis.com/v2/spaces/${encodeURIComponent(meetingCode)}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );
    if (space.name?.startsWith('spaces/')) {
      candidates.unshift(space.name.slice('spaces/'.length));
    }
  } catch (error) {
    console.warn(`[Google Meet] Could not look up space ${meetingCode}:`, error);
  }

  const failures: Array<{ space: string; reason: string }> = [];
  for (const space of candidates) {
    try {
      return await requestJson(
        `https://meet.googleapis.com/v2beta/spaces/${encodeURIComponent(space)}/members`,
        {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${token}`,
            'Content-Type': 'application/json',
          },
        },
        JSON.stringify({ email: instructorEmail, role: 'COHOST' })
      );
    } catch (error: any) {
      if (error.message === 'Member already exists.') {
        return recreateExistingMemberWithRole(token, space, instructorEmail, 'COHOST');
      }
      failures.push({ space, reason: error.message });
    }
  }

  return { ok: false, failures };
}

function assertCoHostAdded(coHost: unknown, instructorEmail?: string | null) {
  if (!instructorEmail) return;
  if ((coHost as { ok?: boolean } | null)?.ok === false) {
    const failures = (coHost as { failures?: Array<{ space: string; reason: string }> }).failures || [];
    const reasons = failures.map((failure) => `${failure.space}: ${failure.reason}`).join('; ');
    throw new Error(`Failed to add ${instructorEmail} as Google Meet co-host${reasons ? ` (${reasons})` : ''}`);
  }
}

async function listConferenceRecords(
  token: string,
  spaceName: string,
  start: Date,
  end: Date
): Promise<ConferenceRecord[]> {
  const params = new URLSearchParams({
    pageSize: '10',
    filter: `space.name = "${spaceName}" AND start_time >= "${start.toISOString()}" AND start_time <= "${end.toISOString()}"`,
  });
  const response = await requestJson<{ conferenceRecords?: ConferenceRecord[] }>(
    `https://meet.googleapis.com/v2/conferenceRecords?${params.toString()}`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  return response.conferenceRecords || [];
}

async function listRecordings(token: string, conferenceRecord: string): Promise<Recording[]> {
  const response = await requestJson<{ recordings?: Recording[] }>(
    `https://meet.googleapis.com/v2/${conferenceRecord}/recordings?pageSize=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  return response.recordings || [];
}

async function listTranscripts(token: string, conferenceRecord: string): Promise<Transcript[]> {
  const response = await requestJson<{ transcripts?: Transcript[] }>(
    `https://meet.googleapis.com/v2/${conferenceRecord}/transcripts?pageSize=100`,
    {
      headers: {
        Authorization: `Bearer ${token}`,
      },
    }
  );
  return response.transcripts || [];
}

function closestEndedConferenceRecord(records: ConferenceRecord[], targetStart: Date): ConferenceRecord | null {
  return records
    .filter((record) => record.name && record.endTime)
    .sort((left, right) => {
      const leftDelta = Math.abs(new Date(left.startTime || left.endTime || 0).getTime() - targetStart.getTime());
      const rightDelta = Math.abs(new Date(right.startTime || right.endTime || 0).getTime() - targetStart.getTime());
      return leftDelta - rightDelta;
    })[0] || null;
}

function artifactText(recordingUrl?: string | null, transcriptUrl?: string | null): string | null {
  if (!transcriptUrl) return null;
  return [
    'Google Meet transcript:',
    transcriptUrl,
    recordingUrl ? `Recording: ${recordingUrl}` : null,
  ].filter(Boolean).join('\n');
}

function formatMeetingDate(date: Date): string {
  return new Intl.DateTimeFormat('he-IL', {
    timeZone: DEFAULT_TIMEZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(date);
}

function formatMeetingTime(time: DateLike): string {
  if (!time) return '';
  if (typeof time === 'string') return time.substring(0, 5);
  return `${time.getUTCHours().toString().padStart(2, '0')}:${time.getUTCMinutes().toString().padStart(2, '0')}`;
}

export function buildMissingGoogleMeetArtifactsAlert(params: {
  cycleName?: string | null;
  instructorName?: string | null;
  instructorEmail?: string | null;
  scheduledDate: Date;
  startTime: DateLike;
  endTime: DateLike;
  joinUrl?: string | null;
  hostEmail?: string | null;
  recordingExpected: boolean;
  transcriptExpected: boolean;
  conferenceRecordFound: boolean;
}): string {
  const expected = [
    params.recordingExpected ? 'הקלטה' : null,
    params.transcriptExpected ? 'תמלול' : null,
  ].filter(Boolean).join(' + ') || 'artifact';
  const reason = params.conferenceRecordFound
    ? 'Google Meet מציג שהפגישה התקיימה, אבל לא החזיר את כל קבצי ההקלטה/תמלול המצופים.'
    : 'לא נמצא conference record לפגישה בחלון הזמן הצפוי.';

  return [
    '⚠️ *חסר artifact מ-Google Meet*',
    '',
    `שיעור: ${params.cycleName || 'ללא שם'}`,
    `מדריך: ${params.instructorName || 'לא ידוע'}${params.instructorEmail ? ` (${params.instructorEmail})` : ''}`,
    `מועד: ${formatMeetingDate(params.scheduledDate)} ${formatMeetingTime(params.startTime)}-${formatMeetingTime(params.endTime)}`,
    `Host: ${params.hostEmail || 'לא ידוע'}`,
    params.joinUrl ? `לינק: ${params.joinUrl}` : null,
    `ציפייה: ${expected}`,
    `סיבה: ${reason}`,
  ].filter(Boolean).join('\n');
}

async function getMeetSpace(token: string, spaceName: string): Promise<GoogleMeetSpace | null> {
  try {
    return await requestJson<GoogleMeetSpace>(
      `https://meet.googleapis.com/v2/${spaceName}`,
      {
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );
  } catch (error) {
    console.warn(`[Google Meet] Could not fetch space config for ${spaceName}:`, error);
    return null;
  }
}

function artifactExpectation(spaceConfig?: GoogleMeetArtifactConfig) {
  if (!spaceConfig) {
    return {
      recordingExpected: true,
      transcriptExpected: true,
    };
  }
  return {
    recordingExpected: spaceConfig?.recordingConfig?.autoRecordingGeneration === 'ON',
    transcriptExpected: spaceConfig?.transcriptionConfig?.autoTranscriptionGeneration === 'ON',
  };
}

async function sendMissingArtifactsAlert(params: {
  meeting: {
    id: string;
    scheduledDate: Date;
    startTime: DateLike;
    endTime: DateLike;
    zoomJoinUrl?: string | null;
    zoomHostEmail?: string | null;
    cycle?: { name?: string | null } | null;
    instructor?: { name?: string | null; email?: string | null } | null;
  };
  recordingExpected: boolean;
  transcriptExpected: boolean;
  conferenceRecordFound: boolean;
}) {
  const message = buildMissingGoogleMeetArtifactsAlert({
    cycleName: params.meeting.cycle?.name,
    instructorName: params.meeting.instructor?.name,
    instructorEmail: params.meeting.instructor?.email,
    scheduledDate: params.meeting.scheduledDate,
    startTime: params.meeting.startTime,
    endTime: params.meeting.endTime,
    joinUrl: params.meeting.zoomJoinUrl,
    hostEmail: params.meeting.zoomHostEmail,
    recordingExpected: params.recordingExpected,
    transcriptExpected: params.transcriptExpected,
    conferenceRecordFound: params.conferenceRecordFound,
  });

  const results = await sendOperationsWhatsApp(message);
  const failed = results.filter((result) => !result.success);
  if (failed.length) {
    throw new Error(`Failed to send Google Meet artifact alert for meeting ${params.meeting.id}: ${failed.map((result) => result.error).join('; ')}`);
  }
}

async function sendMissingArtifactsAlertOnce(params: Parameters<typeof sendMissingArtifactsAlert>[0] & { sentAt: Date }) {
  const claimed = await prisma.meeting.updateMany({
    where: {
      id: params.meeting.id,
      googleMeetArtifactAlertSentAt: null,
    },
    data: { googleMeetArtifactAlertSentAt: params.sentAt },
  });
  if (claimed.count === 0) return false;

  await sendMissingArtifactsAlert(params);
  return true;
}

export async function syncArtifactsForRecentMeetings(options: { limit?: number; now?: Date } = {}) {
  const credentials = readCredentials();
  const now = options.now || new Date();
  const lookbackDays = Number(process.env.GOOGLE_MEET_ARTIFACT_LOOKBACK_DAYS || DEFAULT_ARTIFACT_LOOKBACK_DAYS);
  const readyDelayMinutes = Number(process.env.GOOGLE_MEET_ARTIFACT_READY_DELAY_MINUTES || DEFAULT_ARTIFACT_READY_DELAY_MINUTES);
  const alertDelayMinutes = Number(process.env.GOOGLE_MEET_ARTIFACT_ALERT_DELAY_MINUTES || DEFAULT_ARTIFACT_ALERT_DELAY_MINUTES);
  const lookback = addMinutes(now, -lookbackDays * 24 * 60);
  const tokenByHost = new Map<string, string>();

  const meetings = await prisma.meeting.findMany({
    where: {
      videoProvider: 'google_meet',
      googleMeetSpaceName: { not: null },
      zoomHostEmail: { not: null },
      deletedAt: null,
      scheduledDate: { gte: lookback },
      OR: [
        { zoomRecordingUrl: null },
        { lessonTranscript: null },
      ],
    },
    include: {
      cycle: { select: { name: true } },
      instructor: { select: { name: true, email: true } },
    },
    orderBy: { scheduledDate: 'desc' },
    take: options.limit || 100,
  });

  let checked = 0;
  let updated = 0;
  let skippedNotReady = 0;
  let missingArtifactAlerts = 0;
  let failed = 0;

  for (const meeting of meetings) {
    const host = meeting.zoomHostEmail;
    const spaceName = meeting.googleMeetSpaceName;
    if (!host || !spaceName) continue;

    const start = meetingDateTimeFromDateAndTime(meeting.scheduledDate, meeting.startTime);
    const end = meetingDateTimeFromDateAndTime(meeting.scheduledDate, meeting.endTime);
    if (now.getTime() < addMinutes(end, readyDelayMinutes).getTime()) {
      skippedNotReady += 1;
      continue;
    }

    checked += 1;

    try {
      let token = tokenByHost.get(host);
      if (!token) {
        token = await getAccessToken(credentials, host);
        tokenByHost.set(host, token);
      }

      const space = await getMeetSpace(token, spaceName);
      const expectation = artifactExpectation(space?.config?.artifactConfig);
      const records = await listConferenceRecords(token, spaceName, addMinutes(start, -120), addMinutes(end, 240));
      const record = closestEndedConferenceRecord(records, start);
      if (!record?.name) {
        if (
          !meeting.googleMeetArtifactAlertSentAt
          && now.getTime() >= addMinutes(end, alertDelayMinutes).getTime()
          && (expectation.recordingExpected || expectation.transcriptExpected)
        ) {
          const sent = await sendMissingArtifactsAlertOnce({
            meeting,
            ...expectation,
            conferenceRecordFound: false,
            sentAt: now,
          });
          if (sent) missingArtifactAlerts += 1;
        }
        continue;
      }

      const [recordings, transcripts] = await Promise.all([
        meeting.zoomRecordingUrl ? Promise.resolve([]) : listRecordings(token, record.name),
        meeting.lessonTranscript ? Promise.resolve([]) : listTranscripts(token, record.name),
      ]);

      const recordingUrl = meeting.zoomRecordingUrl
        || recordings.find((recording) => recording.state === 'FILE_GENERATED' && recording.driveDestination?.exportUri)
          ?.driveDestination?.exportUri
        || null;
      const transcriptUrl = meeting.lessonTranscript
        ? null
        : transcripts.find((transcript) => transcript.state === 'FILE_GENERATED' && transcript.docsDestination?.exportUri)
          ?.docsDestination?.exportUri || null;

      const missingExpectedArtifact = (expectation.recordingExpected && !recordingUrl)
        || (expectation.transcriptExpected && !transcriptUrl);
      if (!recordingUrl && !transcriptUrl) {
        if (
          !meeting.googleMeetArtifactAlertSentAt
          && now.getTime() >= addMinutes(end, alertDelayMinutes).getTime()
          && missingExpectedArtifact
        ) {
          const sent = await sendMissingArtifactsAlertOnce({
            meeting,
            ...expectation,
            conferenceRecordFound: true,
            sentAt: now,
          });
          if (sent) missingArtifactAlerts += 1;
        }
        continue;
      }

      await prisma.meeting.update({
        where: { id: meeting.id },
        data: {
          zoomRecordingUrl: recordingUrl || undefined,
          lessonTranscript: meeting.lessonTranscript || artifactText(recordingUrl, transcriptUrl) || undefined,
        },
      });
      updated += 1;
      if (
        !meeting.googleMeetArtifactAlertSentAt
        && now.getTime() >= addMinutes(end, alertDelayMinutes).getTime()
        && missingExpectedArtifact
      ) {
        const sent = await sendMissingArtifactsAlertOnce({
          meeting,
          ...expectation,
          conferenceRecordFound: true,
          sentAt: now,
        });
        if (sent) missingArtifactAlerts += 1;
      }
    } catch (error) {
      failed += 1;
      console.error(`[Google Meet] Failed to sync artifacts for meeting ${meeting.id}:`, error);
    }
  }

  return {
    checked,
    updated,
    skippedNotReady,
    missingArtifactAlerts,
    failed,
    candidates: meetings.length,
  };
}

async function createCalendarEvent(
  credentials: GoogleServiceAccountCredentials,
  host: string,
  params: {
    topic: string;
    lessonStart: Date;
    durationMinutes: number;
    meetLink: string;
  }
): Promise<CalendarEvent> {
  const token = await getAccessToken(credentials, host);
  return requestJson<CalendarEvent>(
    `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(host)}/events?sendUpdates=none`,
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
    },
    JSON.stringify({
      summary: params.topic,
      location: params.meetLink,
      description: `נוצר אוטומטית על ידי CRM דרך ההייטק.\n\nפתיחת חדר: ${DEFAULT_BUFFER_BEFORE_MINUTES} דקות לפני תחילת השיעור.\nGoogle Meet: ${params.meetLink}`,
      start: { dateTime: calendarStart(params.lessonStart).toISOString(), timeZone: DEFAULT_TIMEZONE },
      end: { dateTime: lessonEnd(params.lessonStart, params.durationMinutes).toISOString(), timeZone: DEFAULT_TIMEZONE },
    })
  );
}

async function deleteCalendarEvent(credentials: GoogleServiceAccountCredentials, host: string, eventId: string) {
  const token = await getAccessToken(credentials, host);
  try {
    await requestJson(
      `https://www.googleapis.com/calendar/v3/calendars/${encodeURIComponent(host)}/events/${encodeURIComponent(eventId)}?sendUpdates=none`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`,
        },
      }
    );
  } catch (error) {
    if (!isNotFoundError(error)) throw error;
  }
}

async function endActiveConference(credentials: GoogleServiceAccountCredentials, host: string, spaceName: string) {
  const token = await getAccessToken(credentials, host);
  try {
    await requestJson(
      `https://meet.googleapis.com/v2/${spaceName}:endActiveConference`,
      {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
      },
      '{}'
    );
  } catch (error) {
    console.warn(`[Google Meet] Could not end active conference for ${spaceName}:`, error);
    return false;
  }
  return true;
}

export async function deleteGoogleMeetMeeting(params: {
  hostEmail?: string | null;
  googleMeetSpaceName?: string | null;
  googleCalendarEventIds?: Array<string | null | undefined>;
}) {
  if (!params.hostEmail) return { deletedCalendarEvents: 0, endedActiveConference: false };

  const credentials = readCredentials();
  const uniqueEventIds = Array.from(new Set((params.googleCalendarEventIds || []).filter(Boolean))) as string[];
  let deletedCalendarEvents = 0;

  for (const eventId of uniqueEventIds) {
    await deleteCalendarEvent(credentials, params.hostEmail, eventId);
    deletedCalendarEvents += 1;
  }

  let endedActiveConference = false;
  if (params.googleMeetSpaceName) {
    endedActiveConference = await endActiveConference(credentials, params.hostEmail, params.googleMeetSpaceName);
  }

  return { deletedCalendarEvents, endedActiveConference };
}

export async function createMeeting(params: CreateGoogleMeetParams): Promise<GoogleMeetVideoMeeting | null> {
  const credentials = readCredentials();
  const availability = await findAvailableHost(credentials, params.lessonStart, params.durationMinutes);
  if (!availability) return null;
  const space = await createMeetSpace(credentials, availability.host, params);
  const coHost = await addCoHost(credentials, availability.host, space.meetingCode, params.instructorEmail);
  assertCoHostAdded(coHost, params.instructorEmail);
  const event = await createCalendarEvent(credentials, availability.host, {
    topic: params.topic,
    lessonStart: availability.start,
    durationMinutes: params.durationMinutes,
    meetLink: space.meetingUri,
  });
  return {
    provider: 'google_meet',
    id: space.meetingCode,
    joinUrl: space.meetingUri,
    startUrl: event.htmlLink || null,
    hostEmail: availability.host,
    spaceName: space.name || null,
    calendarEventId: event.id,
    calendarEventUrl: event.htmlLink || null,
    coHost,
  };
}

export async function createCycleMeeting(params: CreateGoogleMeetSeriesParams): Promise<GoogleMeetVideoMeeting | null> {
  const credentials = readCredentials();
  const host = await findAvailableHostForSeries(credentials, params.occurrences);
  if (!host) return null;
  const space = await createMeetSpace(credentials, host, params);
  const coHost = await addCoHost(credentials, host, space.meetingCode, params.instructorEmail);
  assertCoHostAdded(coHost, params.instructorEmail);
  const events = [];
  for (const occurrence of params.occurrences) {
    const event = await createCalendarEvent(credentials, host, {
      topic: params.topic,
      lessonStart: occurrence.lessonStart,
      durationMinutes: occurrence.durationMinutes,
      meetLink: space.meetingUri,
    });
    events.push({
      meetingId: occurrence.meetingId,
      calendarEventId: event.id,
      calendarEventUrl: event.htmlLink || null,
    });
  }
  return {
    provider: 'google_meet',
    id: space.meetingCode,
    joinUrl: space.meetingUri,
    hostEmail: host,
    spaceName: space.name || null,
    calendarEventId: events[0]?.calendarEventId || null,
    calendarEventUrl: events[0]?.calendarEventUrl || null,
    coHost,
    events,
  };
}

/**
 * When a meeting's instructor changes (substitute, swap), the Meet space keeps the
 * co-hosts it was created with. Add the meeting's current instructor as COHOST on
 * each affected Google Meet meeting. Best-effort: never throws; returns a summary.
 */
export async function ensureInstructorCoHostForMeetings(meetingIds: string[]) {
  const summary = { checked: 0, added: 0, skipped: 0, failed: 0 };
  if (!meetingIds.length) return summary;
  const meetings = await prisma.meeting.findMany({
    where: { id: { in: meetingIds }, deletedAt: null, videoProvider: 'google_meet' },
    select: {
      id: true,
      zoomHostEmail: true,
      zoomMeetingId: true,
      zoomJoinUrl: true,
      googleMeetSpaceName: true,
      instructor: { select: { email: true } },
    },
  });
  if (!meetings.length) return summary;

  let credentials: GoogleServiceAccountCredentials;
  try {
    credentials = readCredentials();
  } catch (error) {
    console.warn('[Google Meet] Cannot sync co-hosts — credentials unavailable:', error);
    summary.failed = meetings.length;
    return summary;
  }

  for (const meeting of meetings) {
    summary.checked += 1;
    const email = meeting.instructor?.email?.trim();
    const code = meeting.googleMeetSpaceName?.replace(/^spaces\//, '')
      || meeting.zoomMeetingId
      || meeting.zoomJoinUrl?.split('/').pop()?.split('?')[0];
    if (!email || !meeting.zoomHostEmail || !code) {
      summary.skipped += 1;
      continue;
    }
    try {
      const result = await addCoHost(credentials, meeting.zoomHostEmail, code, email);
      if ((result as { ok?: boolean } | null)?.ok === false) {
        summary.failed += 1;
        console.warn(`[Google Meet] Could not add ${email} as co-host for meeting ${meeting.id}:`, result);
      } else {
        summary.added += 1;
      }
    } catch (error) {
      summary.failed += 1;
      console.warn(`[Google Meet] Co-host sync failed for meeting ${meeting.id}:`, error);
    }
  }
  return summary;
}

export const googleMeetService = {
  createMeeting,
  createCycleMeeting,
  syncArtifactsForRecentMeetings,
  deleteGoogleMeetMeeting,
  ensureInstructorCoHostForMeetings,
};
