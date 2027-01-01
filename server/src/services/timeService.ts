import type { Request } from 'express';
import { DateTime } from 'luxon';
import { Error as MongoError, Types } from 'mongoose';
import { z } from 'zod';
import { TimeAccount, TimeProjects, type Shift, type TimeAccountData, type TimeDocument } from '../models/TimeAccount';
import { AuditLog } from '../models/AuditLog';
import { User } from '../models/User';
import { AppError } from '../utils/AppError';

export const timeZone = 'Europe/Berlin';
export const objectId = z.string().regex(/^[a-f\d]{24}$/);
export const projectName = z.string().trim().min(1).max(100).regex(/^[^\p{Cc}]+$/u);
const timestamp = z.string().regex(/^20\d\d-\d\d-\d\dT\d\d:\d\d$/);
export const entryBody = z.object({ project: projectName, start: timestamp, end: timestamp }).strict();
export const monthQuery = z.object({ month: z.string().regex(/^20\d\d-(0[1-9]|1[0-2])$/) }).strict();

export function localTime(value: string) {
  const local = DateTime.fromISO(value, { zone: timeZone });
  if (!local.isValid || local.toFormat("yyyy-MM-dd'T'HH:mm") !== value || local.getPossibleOffsets().length !== 1) {
    throw new AppError(422, 'INVALID_LOCAL_TIME', 'Choose a valid, unambiguous Berlin time. Check daylight saving changes.');
  }
  return local.toJSDate();
}

export function minuteNow() {
  return new Date(Math.floor(Date.now() / 60_000) * 60_000);
}

export async function projects() {
  return (await TimeProjects.findById('active').lean())?.projects ?? [];
}

export async function assertProject(project: string) {
  if (!(await projects()).includes(project)) {
    throw new AppError(422, 'UNKNOWN_PROJECT', 'Choose a project or location from the current list.');
  }
}

export function timeAccess(request: Request, profile: TimeAccountData | null) {
  const isAdmin = request.auth!.role === 'admin';
  const enabled = !!profile?.enabled;
  const canManage = isAdmin || (enabled && profile?.timeRole === 'manager');
  const canReview = canManage || (enabled && profile?.timeRole === 'supervisor');
  return { isAdmin, enabled, canManage, canReview, assistantAllowed: enabled && !!profile?.assistantAllowed };
}

export async function employee(request: Request) {
  const account = await TimeAccount.findById(request.auth!.userId);
  if (!account?.enabled) throw new AppError(403, 'TIME_DISABLED', 'Time tracking is not enabled for this account.');
  return account;
}

export async function saveAccount(account: TimeDocument) {
  try {
    await account.save({ validateModifiedOnly: true });
  } catch (error) {
    if (error instanceof MongoError.VersionError) {
      throw new AppError(409, 'TIME_CHANGED', 'The timesheet has changed. Refresh and retry.');
    }
    throw error;
  }
}

export function addClockShift(account: TimeDocument, project: string) {
  const startAt = minuteNow();
  if (account.shifts.some(s => s.status === 'open' || (s.status !== 'returned' && s.endAt && s.endAt > startAt))) {
    throw new AppError(409, 'ALREADY_OPEN', 'Finish your current shift before checking in again.');
  }
  const shift: Shift = {
    _id: new Types.ObjectId(), project, startAt, endAt: null, status: 'open', revision: 0,
    source: 'clock', breakMinutes: 0, paidMinutes: 0,
  };
  account.shifts.push(shift);
  return shift;
}

export function completeShift(
  account: TimeDocument, project: string, startAt: Date, endAt: Date, source: Shift['source'], previous?: Shift, confirmedMonth?: string,
) {
  const minutes = (endAt.getTime() - startAt.getTime()) / 60_000;
  if (minutes < 1 || minutes > 1440 || endAt > minuteNow()) {
    throw new AppError(422, 'INVALID_SHIFT', 'Enter a completed shift lasting 1 minute to 24 hours, without future times.');
  }
  const overlaps = account.shifts.some(other =>
    other !== previous && other.status !== 'returned' && other.startAt < endAt && (!other.endAt || other.endAt > startAt));
  if (overlaps) throw new AppError(409, 'OVERLAPPING_SHIFT', 'This time overlaps an existing shift.');
  const breakMinutes = Math.min(60, minutes);
  const updated: Shift = {
    _id: previous?._id ?? new Types.ObjectId(), revision: previous ? previous.revision + 1 : 0,
    project, startAt, endAt, source, status: 'pending', breakMinutes, paidMinutes: minutes - breakMinutes,
    confirmedMonth,
  };
  if (previous) account.shifts[account.shifts.indexOf(previous)] = updated;
  else account.shifts.push(updated);
  return updated;
}

export async function submitEntry(request: Request, account: TimeDocument, source: 'manual' | 'assistant', id?: string) {
  const { project, start, end } = entryBody.parse(request.body);
  const previous = id ? account.shifts.find(s => s._id.toString() === id) : undefined;
  if (id && (!previous || !['open', 'returned'].includes(previous.status))) {
    throw new AppError(409, 'NOT_EDITABLE', 'Only open or returned shifts can be corrected.');
  }
  if (previous?.project !== project) await assertProject(project);
  const previousValues = previous && {
    project: previous.project, startAt: previous.startAt, endAt: previous.endAt, source: previous.source, reason: previous.reason,
    confirmedMonth: previous.confirmedMonth,
  };
  const shift = completeShift(account, project, localTime(start), localTime(end), source, previous);
  await saveAccount(account);
  // A paired browser has no Training role. Attribute the entry to the owner
  // with an explicit assistant source without granting a user session.
  await AuditLog.create({
    actorId: account._id, action: 'time.submitted', targetType: 'shift', targetId: shift._id,
    requestId: request.requestId, ip: request.ip, metadata: { source, revision: shift.revision, previousValues },
  });
  return { id: shift._id, status: shift.status, paidMinutes: shift.paidMinutes, breakMinutes: shift.breakMinutes };
}

export async function monthlyAccounts(month: string, scope: Record<string, unknown>, approvedOnly = false) {
  const first = DateTime.fromISO(month + '-01', { zone: timeZone });
  const start = first.toJSDate();
  const end = first.plus({ months: 1 }).toJSDate();
  // Project only this month's shifts, never credentials or unrelated payroll data.
  const accounts = await TimeAccount.aggregate<Pick<TimeAccountData, '_id' | 'shifts'>>([
    { $match: { ...scope, shifts: { $elemMatch: { startAt: { $gte: start, $lt: end } } } } },
    { $project: {
      shifts: { $filter: { input: '$shifts', as: 's', cond: { $and: [
        { $gte: ['$$s.startAt', start] }, { $lt: ['$$s.startAt', end] },
        ...(approvedOnly ? [{ $eq: ['$$s.status', 'approved'] }] : []),
      ] } } },
    } },
  ]);
  const users = await User.find({ _id: { $in: accounts.map(a => a._id) } }).select('name email').lean();
  const byId = new Map(users.map(user => [user._id.toString(), user]));
  return accounts.flatMap(account => {
    const userId = account._id.toString();
    const user = byId.get(userId);
    return account.shifts.map(shift => ({ userId, name: user?.name ?? 'Former employee', email: user?.email ?? '', shift }));
  }).sort((a, b) => b.shift.startAt.getTime() - a.shift.startAt.getTime());
}

export function shiftDto(shift: Shift, userId: string, name: string, canManage: boolean) {
  return {
    id: shift._id, userId, name, revision: shift.revision, project: shift.project, source: shift.source,
    startAt: shift.startAt, endAt: shift.endAt, breakMinutes: shift.breakMinutes, paidMinutes: shift.paidMinutes,
    status: shift.status, confirmedMonth: shift.confirmedMonth, reason: shift.reason ?? '', reviewerName: shift.reviewerName ?? '',
    ...(canManage && shift.status === 'approved' ? { rateCents: shift.rateCents, amountCents: shift.amountCents } : {}),
  };
}
