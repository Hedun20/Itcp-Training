import { Router } from 'express';
import { Types } from 'mongoose';
import { z } from 'zod';
import { authenticate, requireRole } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { TIME_ROLES, TimeAccount, TimeProjects } from '../models/TimeAccount';
import { User } from '../models/User';
import { recordAudit } from '../services/auditService';
import {
  addClockShift, assertProject, completeShift, employee, minuteNow, monthQuery, monthlyAccounts, objectId,
  projectName, projects, saveAccount, shiftDto, submitEntry, timeAccess,
} from '../services/timeService';
import { changeDraft, confirmSchedule, monthDraft, personalMonth, setSchedule } from '../services/timeSchedule';
import { buildTimeWorkbook } from '../services/timeWorkbook';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';
import { timeAssistantRoutes } from './timeAssistantRoutes';

const router = Router();
const params = z.object({ id: objectId });
const admin = requireRole('admin');

router.use((_request, response, next) => {
  response.set('Cache-Control', 'private, no-store');
  next();
});
router.use('/assistant', timeAssistantRoutes);
router.use(authenticate);

router.get('/', validate({ query: monthQuery }), asyncHandler(async (request, response) => {
  const { month } = monthQuery.parse(request.query);
  const userId = request.auth!.userId;
  const self = request.user!._id;
  const profile = await personalMonth(self, month);
  const access = timeAccess(request, profile);
  const scope = access.canManage ? {} : access.canReview ? { $or: [{ _id: self }, { supervisorId: self }] } : { _id: self };
  const rows = await monthlyAccounts(month, scope);
  const own = rows.filter(row => row.userId === userId);
  const team = rows.filter(row => row.userId !== userId);
  const open = profile?.shifts.find(s => s.status === 'open');
  const available = access.enabled || access.isAdmin ? await projects() : [];
  response.json({ data: {
    ...access, projects: available,
    schedule: profile?.enabled ? profile.schedule ?? null : null,
    draft: profile?.enabled ? monthDraft(profile, month, available) : null,
    openShift: open ? shiftDto(open, userId, request.user!.name, false) : null,
    shifts: own.map(row => shiftDto(row.shift, userId, row.name, access.canManage)),
    team: team.map(row => shiftDto(row.shift, row.userId, row.name, access.canManage)),
  } });
}));

router.put('/schedule', asyncHandler(async (request, response) => {
  response.json({ data: await setSchedule(request) });
}));

router.put('/schedule/days/:date', asyncHandler(async (request, response) => {
  response.json({ data: await changeDraft(request, await employee(request), 'manual') });
}));

router.post('/schedule/confirm', asyncHandler(async (request, response) => {
  response.json({ data: await confirmSchedule(request) });
}));

router.post('/check-in', validate({ body: z.object({ project: projectName }).strict() }),
  asyncHandler(async (request, response) => {
    const account = await employee(request);
    await assertProject(request.body.project);
    const shift = addClockShift(account, request.body.project);
    await saveAccount(account);
    await recordAudit(request, 'time.checked_in', 'shift', shift._id, { project: shift.project, startAt: shift.startAt });
    response.status(201).json({ data: { id: shift._id, startAt: shift.startAt } });
  }),
);

router.post('/check-out', validate({ body: params.strict() }), asyncHandler(async (request, response) => {
  const account = await employee(request);
  const open = account.shifts.find(s => s.status === 'open' && s._id.toString() === request.body.id);
  if (!open) throw new AppError(409, 'NOT_OPEN', 'This shift is no longer open.');
  const shift = completeShift(account, open.project, open.startAt, minuteNow(), 'clock', open);
  await saveAccount(account);
  await recordAudit(request, 'time.submitted', 'shift', shift._id, { source: shift.source, revision: shift.revision });
  response.json({ data: { id: shift._id, status: shift.status, paidMinutes: shift.paidMinutes } });
}));

router.post('/entries', asyncHandler(async (request, response) => {
  response.status(201).json({ data: await submitEntry(request, await employee(request), 'manual') });
}));

router.put('/entries/:id', validate({ params }), asyncHandler(async (request, response) => {
  response.json({ data: await submitEntry(request, await employee(request), 'manual', String(request.params.id)) });
}));

const review = z.object({
  revision: z.number().int().nonnegative(),
  decision: z.enum(['approve', 'return']),
  reason: z.string().trim().max(500).optional(),
}).strict().refine(value => value.decision !== 'return' || !!value.reason, 'Provide a reason for returning the shift.');

router.post('/entries/:id/review', validate({ params, body: review }), asyncHandler(async (request, response) => {
  const self = request.user!._id;
  const access = timeAccess(request, await TimeAccount.findById(self).select('enabled timeRole').lean());
  if (!access.canReview) throw new AppError(403, 'FORBIDDEN', 'Review access is required.');
  const account = await TimeAccount.findOne({
    'shifts._id': request.params.id, _id: { $ne: self }, ...(!access.canManage ? { supervisorId: self } : {}),
  });
  if (!account) throw new AppError(403, 'FORBIDDEN', 'You cannot review this shift.');
  const shift = account.shifts.find(s => s._id.toString() === request.params.id)!;
  const { decision, reason, revision } = review.parse(request.body);
  if (shift.status !== 'pending' || revision !== shift.revision) {
    throw new AppError(409, 'SHIFT_CHANGED', 'The shift has changed. Refresh before reviewing it.');
  }
  if (decision === 'approve') {
    if (!account.rateCents) throw new AppError(409, 'RATE_REQUIRED', 'Ask an administrator to set an hourly rate before approval.');
    shift.rateCents = account.rateCents;
    shift.amountCents = Math.round(account.rateCents * shift.paidMinutes / 60);
    shift.status = 'approved';
  } else {
    shift.status = 'returned';
    shift.reason = reason;
  }
  shift.reviewedBy = self;
  shift.reviewerName = request.user!.name;
  shift.reviewedAt = new Date();
  shift.revision += 1;
  await saveAccount(account);
  await recordAudit(request, decision === 'approve' ? 'time.approved' : 'time.returned', 'shift', shift._id, {
    employeeId: account._id, revision: shift.revision, reason: shift.reason,
  });
  response.json({ data: { id: shift._id, status: shift.status, revision: shift.revision } });
}));

router.get('/payroll.xlsx', validate({ query: monthQuery }), asyncHandler(async (request, response) => {
  const { month } = monthQuery.parse(request.query);
  const self = request.user!._id;
  if (!timeAccess(request, await TimeAccount.findById(self).select('enabled timeRole').lean()).canManage) {
    throw new AppError(403, 'FORBIDDEN', 'Management access is required for payroll.');
  }
  const rows = await monthlyAccounts(month, {}, true);
  const file = await buildTimeWorkbook(month, rows.map(({ userId, name, email, shift }) => ({
    userId, name, email, project: shift.project, startAt: shift.startAt.toISOString(), endAt: shift.endAt!.toISOString(),
    breakMinutes: shift.breakMinutes, paidMinutes: shift.paidMinutes, source: shift.source,
    rateCents: shift.rateCents!, amountCents: shift.amountCents!,
    approvedBy: shift.reviewerName!, approvedAt: shift.reviewedAt!.toISOString(),
  })));
  await recordAudit(request, 'time.exported', 'user', self, { month, shifts: rows.length });
  response.attachment(`ITCP-Payroll-${month}.xlsx`).send(file);
}));

router.get('/setup', admin, asyncHandler(async (_request, response) => {
  const [accounts, users, list] = await Promise.all([
    TimeAccount.find().select('enabled timeRole supervisorId rateCents assistantAllowed').lean(),
    User.find().select('name email role status').sort({ name: 1 }).lean(),
    projects(),
  ]);
  const profiles = new Map(accounts.map(profile => [profile._id.toString(), profile]));
  response.json({ data: {
    projects: list,
    users: users.map(({ _id, name, email, role, status }) => {
      const account = profiles.get(_id.toString());
      return {
        id: _id, name, email, role, status, enabled: account?.enabled ?? false,
        timeRole: account?.timeRole ?? 'employee', supervisorId: account?.supervisorId ?? null,
        rateCents: account?.rateCents ?? null, assistantAllowed: account?.assistantAllowed ?? false,
      };
    }),
  } });
}));

const projectList = z.object({
  projects: z.array(projectName).max(200).refine(values => new Set(values.map(v => v.toLowerCase())).size === values.length),
}).strict();

router.put('/projects', admin, validate({ body: projectList }), asyncHandler(async (request, response) => {
  await TimeProjects.updateOne({ _id: 'active' }, { $set: { projects: request.body.projects } }, { upsert: true });
  await recordAudit(request, 'time.projects_changed', 'user', request.user!._id, { projects: request.body.projects });
  response.json({ data: { projects: request.body.projects } });
}));

const settings = z.object({
  enabled: z.boolean(), timeRole: z.enum(TIME_ROLES), supervisorId: objectId.nullable(),
  rateCents: z.number().int().min(1).max(1_000_000).nullable(), assistantAllowed: z.boolean().default(false),
}).strict();

router.put('/users/:id', admin, validate({ params, body: settings }), asyncHandler(async (request, response) => {
  const body = settings.parse(request.body);
  const user = await User.findById(request.params.id);
  if (!user) throw new AppError(404, 'USER_NOT_FOUND', 'User not found.');
  if (body.enabled && user.status !== 'active') throw new AppError(409, 'INACTIVE', 'Activate this user first.');
  if (body.supervisorId) {
    const supervisor = await User.findOne({ _id: body.supervisorId, status: 'active' }).lean();
    if (!supervisor || user._id.equals(supervisor._id) || (supervisor.role !== 'admin' && !await TimeAccount.exists({
      _id: supervisor._id, enabled: true, timeRole: { $in: ['supervisor', 'manager'] },
    }))) throw new AppError(422, 'INVALID_SUPERVISOR', 'Choose another active supervisor or manager.');
  }
  const account = await TimeAccount.findById(user._id).select('+assistantHash') ?? new TimeAccount({ _id: user._id });
  if (!body.enabled && account.shifts.some(s => s.status === 'open')) {
    throw new AppError(409, 'OPEN_SHIFT', 'Close the open shift before disabling time tracking.');
  }
  const previousRate = account.rateCents;
  account.enabled = body.enabled;
  account.timeRole = body.timeRole;
  account.rateCents = body.rateCents;
  account.supervisorId = body.supervisorId ? new Types.ObjectId(body.supervisorId) : null;
  account.assistantAllowed = body.enabled && body.assistantAllowed;
  if (!account.assistantAllowed) {
    account.assistantHash = undefined;
    account.assistantExpires = undefined;
  }
  await saveAccount(account);
  await recordAudit(request, 'time.profile_changed', 'user', user._id, {
    enabled: body.enabled, timeRole: body.timeRole, supervisorId: body.supervisorId,
    rateChanged: previousRate !== body.rateCents, assistantAllowed: account.assistantAllowed,
  });
  response.json({ data: { id: user._id } });
}));

export { router as timeRoutes };
