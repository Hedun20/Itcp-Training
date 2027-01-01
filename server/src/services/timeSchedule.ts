import { createHash } from 'node:crypto';
import type { Request } from 'express';
import { DateTime } from 'luxon';
import { z } from 'zod';
import { AuditLog } from '../models/AuditLog';
import { TimeAccount, type DraftDay, type TimeAccountData, type TimeDocument } from '../models/TimeAccount';
import { AppError } from '../utils/AppError';
import { recordAudit } from './auditService';
import {
  assertProject, completeShift, employee, localTime, minuteNow, monthQuery, projectName, projects, saveAccount, timeZone,
} from './timeService';
import { hesseHolidays } from './workCalendar';

const dateField = z.string().regex(/^20\d\d-\d\d-\d\d$/)
  .refine(value => DateTime.fromISO(value, { zone: timeZone }).toISODate() === value);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const settings = z.object({
  active: z.boolean(), project: projectName, startDate: dateField, excludeHolidays: z.boolean(),
  startTime: clock.refine(value => value < '15:00'),
}).strict();
const edit = z.discriminatedUnion('action', [
  z.object({ action: z.literal('skip') }).strict(),
  z.object({ action: z.literal('reset') }).strict(),
  z.object({ action: z.literal('adjust'), project: projectName, start: clock, end: clock }).strict(),
]);
const confirmation = monthQuery.extend({ confirmed: z.literal(true), version: z.string().min(1).max(128) }).strict();

function localDate(value: string) {
  return DateTime.fromISO(value, { zone: timeZone });
}

// Include shifts crossing into the month, not only the ones starting here.
// Keep unrelated months and employee pay details out of the draft query.
export async function personalMonth(id: TimeAccountData['_id'], month: string) {
  const first = localDate(month + '-01');
  const start = first.toJSDate();
  const end = first.plus({ months: 1 }).toJSDate();
  const [profile] = await TimeAccount.aggregate<TimeAccountData>([
    { $match: { _id: id } },
    { $project: {
      enabled: 1, timeRole: 1, assistantAllowed: 1, schedule: 1,
      confirmedMonths: { $filter: {
        input: { $ifNull: ['$confirmedMonths', []] }, as: 'm', cond: { $eq: ['$$m.month', month] },
      } },
      draftChanges: { $filter: {
        input: { $ifNull: ['$draftChanges', []] }, as: 'd', cond: { $eq: [{ $substrBytes: ['$$d.date', 0, 7] }, month] },
      } },
      shifts: { $filter: { input: '$shifts', as: 's', cond: { $or: [
        { $eq: ['$$s.status', 'open'] },
        { $and: [{ $lt: ['$$s.startAt', end] }, { $gt: ['$$s.endAt', start] }] },
      ] } } },
    } },
    { $unset: ['shifts.rateCents', 'shifts.amountCents'] },
  ]);
  return profile ?? null;
}

function recorded(account: TimeAccountData, day: DateTime) {
  const start = day.toJSDate();
  const end = day.plus({ days: 1 }).toJSDate();
  return account.shifts.some(s => s.startAt < end && (s.endAt ? s.endAt > start : s.startAt >= start));
}

function scheduledEnd(start: string) {
  return String(Number(start.slice(0, 2)) + 9).padStart(2, '0') + start.slice(2);
}

function paidTime(start: string, end: string) {
  const minutes = (value: string) => Number(value.slice(0, 2)) * 60 + Number(value.slice(3));
  return Math.max(0, minutes(end) - minutes(start) - 60);
}

// Drafts are projections of the personal schedule. Persist exceptions only.
// Opening the calendar never creates attendance, review tasks or payroll.
export function monthDraft(account: TimeAccountData, month: string, projectList: string[]) {
  const snapshot = account.confirmedMonths.find(item => item.month === month);
  if (snapshot) return {
    month, days: snapshot.days, version: snapshot.version, paidMinutes: snapshot.paidMinutes,
    confirmed: true, canConfirm: false, confirmedAt: snapshot.confirmedAt,
  };
  const schedule = account.schedule;
  if (!schedule?.active || month < schedule.startDate.slice(0, 7)) return null;
  const first = localDate(month + '-01');
  const end = first.plus({ months: 1 });
  const holidays = schedule.excludeHolidays ? hesseHolidays(first.year) : new Set<string>();
  const edits = new Map(account.draftChanges.map(item => [item.date, item]));
  const days: DraftDay[] = [];
  const startTime = schedule.startTime;
  const endTime = scheduledEnd(startTime);
  for (let day = first; day < end; day = day.plus({ days: 1 })) {
    const date = day.toISODate()!;
    if (day.weekday > 5 || date < schedule.startDate) continue;
    const change = edits.get(date);
    const start = change?.start ?? startTime;
    const finish = change?.end ?? endTime;
    const project = change?.project ?? schedule.project;
    let status: DraftDay['status'] = 'planned';
    if (recorded(account, day)) status = 'recorded';
    else if (change?.action === 'skip') status = 'skipped';
    else if (change?.action !== 'adjust' && holidays.has(date)) status = 'holiday';
    else if (!projectList.includes(project)) status = 'conflict';
    days.push({
      date, project, start, end: finish, status, source: change?.source ?? 'schedule',
      paidMinutes: status === 'planned' ? paidTime(start, finish) : 0,
    });
  }
  const planned = days.filter(d => d.status === 'planned');
  const last = planned.at(-1);
  const open = account.shifts.some(s => s.status === 'open' && s.startAt < end.toJSDate());
  const canConfirm = !!last && !open && !days.some(d => d.status === 'conflict')
    && localTime(last.date + 'T' + last.end) <= minuteNow();
  const version = createHash('sha256').update(JSON.stringify([String(account._id), month, days])).digest('hex');
  return {
    month, days, version, confirmed: false, canConfirm,
    paidMinutes: planned.reduce((sum, d) => sum + d.paidMinutes, 0),
  };
}

export async function setSchedule(request: Request) {
  const account = await employee(request);
  const value = settings.parse(request.body);
  if (value.active || value.project !== account.schedule?.project) await assertProject(value.project);
  const previous = account.schedule;
  account.schedule = value;
  await saveAccount(account);
  await recordAudit(request, 'time.schedule_changed', 'user', account._id, { previous, schedule: value });
  return value;
}

export async function changeDraft(request: Request, account: TimeDocument, source: 'manual' | 'assistant') {
  const date = dateField.parse(request.params.date);
  const change = edit.parse(request.body);
  const day = localDate(date);
  const schedule = account.schedule;
  if (!schedule?.active || date < schedule.startDate || day.weekday > 5) {
    throw new AppError(422, 'NO_SCHEDULED_DAY', 'Choose a weekday covered by the active schedule.');
  }
  if (account.confirmedMonths.some(item => item.month === date.slice(0, 7)) || recorded(account, day)) {
    throw new AppError(409, 'DAY_LOCKED', 'Only unsubmitted draft days can be changed.');
  }
  const previous = account.draftChanges.find(d => d.date === date);
  account.draftChanges = account.draftChanges.filter(d => d.date !== date);
  if (change.action === 'adjust') {
    if (change.start >= change.end) throw new AppError(422, 'INVALID_INTERVAL', 'End must be after start on the same day.');
    await assertProject(change.project);
  }
  // An assistant restoring a previously skipped day must remain visible to
  // the employee, even though its interval follows the default schedule.
  if (change.action !== 'reset' || source === 'assistant') {
    account.draftChanges.push({ date, source, ...change });
  }
  await saveAccount(account);
  await AuditLog.create({
    actorId: account._id, action: 'time.draft_changed', targetType: 'user', targetId: account._id,
    requestId: request.requestId, ip: request.ip, metadata: { date, source, previous, change },
  });
  return { date, action: change.action };
}

export async function confirmSchedule(request: Request) {
  const { month, version } = confirmation.parse(request.body);
  const account = await employee(request);
  const draft = monthDraft(account, month, await projects());
  if (!draft || draft.confirmed || draft.version !== version) {
    throw new AppError(409, 'DRAFT_CHANGED', 'The draft has changed or was already confirmed. Refresh and review it again.');
  }
  if (!draft.canConfirm) {
    throw new AppError(409, 'NOT_READY', 'Finish all scheduled hours, close open shifts and resolve project conflicts first.');
  }
  const shifts = draft.days.filter(day => day.status === 'planned').map(day =>
    completeShift(account, day.project, localTime(day.date + 'T' + day.start), localTime(day.date + 'T' + day.end),
      day.source, undefined, month));
  // One version-checked write includes the attestation, snapshot and every
  // pending shift. A concurrent correction or double click cannot partially apply.
  const confirmedAt = new Date();
  account.confirmedMonths.push({ month, confirmedAt, version, days: draft.days, paidMinutes: draft.paidMinutes });
  account.draftChanges = account.draftChanges.filter(d => !d.date.startsWith(month + '-'));
  await saveAccount(account);
  await recordAudit(request, 'time.month_confirmed', 'user', account._id, {
    month, version, confirmedAt, paidMinutes: draft.paidMinutes, shiftIds: shifts.map(s => s._id),
  });
  return { month, confirmedAt, paidMinutes: draft.paidMinutes, submitted: shifts.length };
}
