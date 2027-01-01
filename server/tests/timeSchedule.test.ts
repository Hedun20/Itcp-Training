import ExcelJS from 'exceljs';
import type { Express } from 'express';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { connectDatabase } from '../src/config/database';
import { AuditLog } from '../src/models/AuditLog';
import { TimeAccount, TimeProjects } from '../src/models/TimeAccount';
import { User, type UserDocument } from '../src/models/User';
import { signAccessToken } from '../src/services/tokenService';

const base = '/api/v1/time';
const browser = base + '/assistant/browser';
const month = '2025-01';
const schedule = { active: true, project: 'Remote', startDate: '2025-01-27', startTime: '08:00', excludeHolidays: true };
const adjustment = { action: 'adjust', project: 'Site', start: '09:30', end: '15:00' };
const entry = { project: 'Site', start: '2025-01-27T09:30', end: '2025-01-27T15:00' };
let app: Express;
let owner: UserDocument, supervisor: UserDocument, outsider: UserDocument, admin: UserDocument;

const auth = (user: UserDocument) => 'Bearer ' + signAccessToken(user);
const put = (path: string, body: object, user = owner) =>
  request(app).put(base + path).set('Authorization', auth(user)).send(body);
const post = (path: string, body: object, user = owner) =>
  request(app).post(base + path).set('Authorization', auth(user)).send(body);
const view = async (user = owner, period = month) =>
  (await request(app).get(base + '?month=' + period).set('Authorization', auth(user)).expect(200)).body.data;
const confirm = (version: string, period = month, user = owner) =>
  post('/schedule/confirm', { month: period, version, confirmed: true }, user);
const edit = (date: string, body: object) => put('/schedule/days/' + date, body);
const enable = async () => { await put('/schedule', schedule).expect(200); };

async function pairBrowser() {
  const agent = request.agent(app);
  const challenge = await agent.post(browser + '/request').send({}).expect(201);
  await post('/assistant/pair', { code: challenge.body.data.code }).expect(200);
  return agent;
}

async function payroll() {
  const file = await request(app).get(base + '/payroll.xlsx?month=' + month)
    .set('Authorization', auth(admin)).responseType('blob').expect(200);
  const workbook = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(file.body).buffer);
  return workbook.getWorksheet('Shifts')!;
}

beforeAll(async () => {
  await connectDatabase();
  app = createApp();
});

beforeEach(async () => {
  const user = (name: string) => {
    const email = name + '@example.test';
    return { name, email, normalizedEmail: email, status: 'active', role: name === 'admin' ? 'admin' : 'learner' };
  };
  [owner, supervisor, outsider, admin] = await Promise.all([
    User.create(user('owner')), User.create(user('supervisor')), User.create(user('outsider')), User.create(user('admin')),
  ]);
  await TimeAccount.create([
    { _id: owner._id, enabled: true, supervisorId: supervisor._id, assistantAllowed: true, rateCents: 2500 },
    { _id: supervisor._id, enabled: true, timeRole: 'supervisor' },
    { _id: outsider._id, enabled: true, timeRole: 'supervisor' },
  ]);
  await TimeProjects.create({ _id: 'active', projects: ['Remote', 'Site'] });
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('personal schedule drafts', () => {
  it('prepares 20 working days in January 2027, waiting for the last Berlin shift to end', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2027-01-29T15:59:59Z'));
    const january = '2027-01';
    const settings = { ...schedule, startDate: '2027-01-01' };
    await put('/schedule', settings).expect(200);
    const preview = await view(owner, january);
    expect(preview.schedule).toMatchObject(settings);
    expect(preview.shifts).toEqual([]);
    expect(preview.draft).toMatchObject({ month: january, confirmed: false, canConfirm: false, paidMinutes: 160 * 60 });
    expect(preview.draft.days).toContainEqual(expect.objectContaining({ date: '2027-01-01', status: 'holiday' }));
    const work = preview.draft.days.filter((day: { status: string }) => day.status === 'planned');
    expect(work).toHaveLength(20);
    expect(work[0]).toMatchObject({ date: '2027-01-04', start: '08:00', end: '17:00', paidMinutes: 480, source: 'schedule' });
    expect(work.at(-1)).toMatchObject({ date: '2027-01-29' });
    await confirm(preview.draft.version, january).expect(409);
    clock.mockReturnValue(Date.parse('2027-01-29T16:00:00Z'));
    const ready = (await view(owner, january)).draft;
    expect(ready.canConfirm).toBe(true);
    await confirm(ready.version, january).expect(200);
    const submitted = await view(owner, january);
    expect(submitted.shifts).toHaveLength(20);
    expect(submitted.shifts[0]).toMatchObject({
      startAt: '2027-01-29T07:00:00.000Z', endAt: '2027-01-29T16:00:00.000Z', paidMinutes: 480, breakMinutes: 60,
      source: 'schedule', status: 'pending', confirmedMonth: january,
    });
    expect((await view(owner, '2027-02')).draft).toMatchObject({ confirmed: false, canConfirm: false, paidMinutes: 9600 });
  });

  it('scopes the draft to its owner and requires explicit confirmation before supervisor review and payroll', async () => {
    await request(app).put(base + '/schedule').send(schedule).expect(401);
    await put('/schedule', schedule, admin).expect(403);
    await put('/schedule', { ...schedule, userId: outsider.id }).expect(422);
    await enable();
    const draft = (await view()).draft;
    expect(draft.days).toHaveLength(5);
    expect(draft.paidMinutes).toBe(5 * 480);
    expect(await view(supervisor)).toMatchObject({ schedule: null, draft: null, team: [] });
    expect((await payroll()).rowCount).toBe(3);
    await confirm(draft.version, month, supervisor).expect(409);
    await post('/schedule/confirm', { month, version: draft.version, confirmed: false }).expect(422);
    await post('/schedule/confirm', { month, version: draft.version }).expect(422);
    await confirm(draft.version).expect(200);
    expect((await view(outsider)).team).toEqual([]);
    const team = (await view(supervisor)).team;
    expect(team).toHaveLength(5);
    expect(team[0]).toMatchObject({ source: 'schedule', status: 'pending', confirmedMonth: month, userId: owner.id });
    expect((await payroll()).rowCount).toBe(3);
    const path = '/entries/' + team[0].id + '/review';
    const decision = { revision: team[0].revision, decision: 'approve' };
    await post(path, decision, owner).expect(403);
    await post(path, decision, outsider).expect(403);
    await post(path, decision, supervisor).expect(200);
    const report = await payroll();
    expect(report.rowCount).toBe(4);
    expect(report.getCell('J4').value).toBe(200);
    expect(report.getCell('K4').value).toBe('schedule');
  });

  it('validates work dates and hours, rejects stale previews and applies only current corrections', async () => {
    for (const changes of [{ startDate: '2025-02-29' }, { startTime: '15:00' }, { project: 'Missing' }]) {
      await put('/schedule', { ...schedule, ...changes }).expect(422);
    }
    await enable();
    const draft = (await view()).draft;
    await edit('2025-01-28', { ...adjustment, end: '08:30' }).expect(422);
    await edit('2025-01-28', { ...adjustment, paidMinutes: 480 }).expect(422);
    await edit('2025-01-27', { action: 'skip' }).expect(200);
    await edit('2025-01-28', adjustment).expect(200);
    await edit('2025-01-29', { action: 'skip' }).expect(200);
    await edit('2025-01-29', { action: 'reset' }).expect(200);
    await confirm(draft.version).expect(409);
    const current = await view();
    expect(current.shifts).toEqual([]);
    expect(current.draft.paidMinutes).toBe(3 * 480 + 270);
    expect(current.draft.days[0]).toMatchObject({ status: 'skipped', source: 'manual' });
    expect(current.draft.days[1]).toMatchObject({ status: 'planned', source: 'manual', project: 'Site', paidMinutes: 270 });
    expect(current.draft.days[2]).toMatchObject({ status: 'planned', source: 'schedule' });
    await confirm(current.draft.version).expect(200);
    const submitted = await view();
    expect(submitted.shifts).toHaveLength(4);
    expect(submitted.shifts).toContainEqual(expect.objectContaining({ source: 'manual', paidMinutes: 270, breakMinutes: 60 }));
    expect(submitted.draft).toMatchObject({ confirmed: true, canConfirm: false });
    await edit('2025-01-27', { action: 'reset' }).expect(409);
    expect(await AuditLog.countDocuments({ action: 'time.schedule_changed', actorId: owner._id })).toBe(1);
    expect(await AuditLog.countDocuments({ action: 'time.draft_changed', 'metadata.source': 'manual' })).toBe(4);
  });

  it('creates one set of shifts and one month confirmation under concurrent submissions', async () => {
    await enable();
    const { version } = (await view()).draft;
    const attempts = await Promise.all([confirm(version), confirm(version)]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    await confirm(version).expect(409);
    expect((await view()).shifts).toHaveLength(5);
    expect(await AuditLog.countDocuments({ action: 'time.month_confirmed', actorId: owner._id })).toBe(1);
  });

  it('keeps the original attestation when the next month has different hours and a different project', async () => {
    await enable();
    expect((await view(owner, '2024-12')).draft).toBeNull();
    await edit('2025-01-24', adjustment).expect(422);
    await edit('2025-02-01', adjustment).expect(422);
    await edit('2025-01-27', adjustment).expect(200);
    await confirm((await view()).draft.version).expect(200);
    const snapshot = await view();
    await put('/schedule', { ...schedule, startDate: '2025-02-01', project: 'Site', startTime: '09:30' }).expect(200);
    const first = (await view(owner, '2025-02')).draft.days[0];
    expect(first).toMatchObject({ date: '2025-02-03', project: 'Site', start: '09:30', end: '18:30', paidMinutes: 480 });
    expect(await view()).toMatchObject({ draft: snapshot.draft, shifts: snapshot.shifts });
  });

  it('blocks monthly submission while a real clock entry remains open', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2025-01-27T07:00:00Z'));
    await enable();
    await post('/check-in', { project: 'Site' }).expect(201);
    clock.mockReturnValue(Date.parse('2025-02-01T10:00:00Z'));
    const { draft, openShift } = await view();
    expect(openShift.status).toBe('open');
    expect(draft.canConfirm).toBe(false);
    await confirm(draft.version).expect(409);
    expect((await view()).shifts).toHaveLength(1);
  });

  it('preserves actual and returned entries and avoids overlaps from the previous night', async () => {
    await enable();
    const { version } = (await view()).draft;
    await post('/entries', { ...entry, start: '2025-01-26T23:00', end: '2025-01-27T10:00' }).expect(201);
    const returned = await post('/entries', { ...entry, start: '2025-01-28T09:00', end: '2025-01-28T16:00' }).expect(201);
    await post('/entries/' + returned.body.data.id + '/review',
      { revision: 0, decision: 'return', reason: 'Correct the end time' }, supervisor).expect(200);
    await confirm(version).expect(409);
    const current = (await view()).draft;
    expect(current.days[0]).toMatchObject({ date: '2025-01-27', status: 'recorded' });
    expect(current.days[1]).toMatchObject({ date: '2025-01-28', status: 'recorded' });
    expect(current.paidMinutes).toBe(3 * 480);
    await edit('2025-01-27', adjustment).expect(409);
    await confirm(current.version).expect(200);
    expect((await view()).shifts).toHaveLength(5);
  });

  it('blocks submission if the scheduled project disappears', async () => {
    await enable();
    const { version } = (await view()).draft;
    await put('/projects', { projects: ['Site'] }, admin).expect(200);
    const current = (await view()).draft;
    expect(current.canConfirm).toBe(false);
    expect(current.days[0].status).toBe('conflict');
    await confirm(version).expect(409);
    await confirm(current.version).expect(409);
    expect((await view()).shifts).toHaveLength(0);
  });
});

describe('paired browser draft access', () => {
  it('lets the assistant edit draft days while reserving confirmation for the owner', async () => {
    await enable();
    const agent = await pairBrowser();
    const status = (await agent.get(browser).expect(200)).body.data;
    expect(status.schedule).toMatchObject(schedule);
    expect(status).not.toHaveProperty('draft');
    expect(status).not.toHaveProperty('shifts');
    const before = (await view()).draft;
    const path = browser + '/days/2025-01-27';
    await agent.post(browser + '/entries').send(entry).expect(403);
    await agent.put(base + '/schedule').send(schedule).expect(401);
    await agent.put(path).set('Origin', 'https://other.invalid').send(adjustment).expect(403);
    await agent.put(path).send({ ...adjustment, userId: outsider.id }).expect(422);
    await agent.put(path).send(adjustment).expect(200);
    await agent.put(browser + '/days/2025-01-28').send({ action: 'skip' }).expect(200);
    await confirm(before.version).expect(409);
    const current = await view();
    expect(current.shifts).toEqual([]);
    expect(current.draft.days[0]).toMatchObject({ project: 'Site', source: 'assistant', paidMinutes: 270 });
    expect(current.draft.days[1]).toMatchObject({ status: 'skipped', source: 'assistant' });
    await agent.post(base + '/schedule/confirm').send({ month, version: current.draft.version, confirmed: true }).expect(401);
    await confirm(current.draft.version).expect(200);
    expect((await view(supervisor)).team).toContainEqual(expect.objectContaining({
      project: 'Site', source: 'assistant', status: 'pending', paidMinutes: 270, confirmedMonth: month,
    }));
    expect(await AuditLog.countDocuments({ actorId: owner._id, action: 'time.draft_changed', 'metadata.source': 'assistant' })).toBe(2);
    await agent.put(path).send(adjustment).expect(409);
  });

  it('shows who restored a skipped shift and still respects the holiday calendar', async () => {
    await put('/schedule', { ...schedule, startDate: '2025-01-01' }).expect(200);
    const agent = await pairBrowser();
    await edit('2025-01-01', adjustment).expect(200);
    await edit('2025-01-02', { action: 'skip' }).expect(200);
    for (const date of ['2025-01-01', '2025-01-02']) {
      await agent.put(browser + '/days/' + date).send({ action: 'reset' }).expect(200);
    }
    const current = (await view()).draft;
    expect(current.days[0]).toMatchObject({ status: 'holiday', source: 'assistant', paidMinutes: 0 });
    expect(current.days[1]).toMatchObject({ status: 'planned', source: 'assistant', paidMinutes: 480 });
  });

  it('prevents a paused schedule or revoked pairing from bypassing monthly confirmation', async () => {
    await enable();
    const agent = await pairBrowser();
    const { version } = (await view()).draft;
    await put('/schedule', { ...schedule, active: false }).expect(200);
    await agent.post(browser + '/entries').send(entry).expect(403);
    await confirm(version).expect(409);
    await enable();
    await request(app).delete(base + '/assistant').set('Authorization', auth(owner)).expect(204);
    await agent.put(browser + '/days/2025-01-27').send(adjustment).expect(403);
    await agent.post(browser + '/entries').send(entry).expect(403);
    expect((await view()).shifts).toEqual([]);
  });

  it('denies both draft and direct writes when the owner loses tracking access', async () => {
    await enable();
    const agent = await pairBrowser();
    await put('/users/' + owner.id, {
      enabled: false, timeRole: 'employee', assistantAllowed: false, supervisorId: supervisor.id, rateCents: 2500,
    }, admin).expect(200);
    await agent.put(browser + '/days/2025-01-27').send(adjustment).expect(403);
    await agent.post(browser + '/entries').send(entry).expect(403);
    await put('/schedule', schedule).expect(403);
  });
});
