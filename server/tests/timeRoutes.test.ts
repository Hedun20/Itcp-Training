import ExcelJS from 'exceljs';
import type { Express } from 'express';
import request from 'supertest';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../src/app';
import { connectDatabase } from '../src/config/database';
import { AuditLog } from '../src/models/AuditLog';
import { User, type IUser } from '../src/models/User';
import { signAccessToken } from '../src/services/tokenService';

let app: Express;
const base = '/api/v1/time';
const project = 'Frankfurt';
const entry = { project, start: '2023-01-03T08:00', end: '2023-01-03T17:00' };
const payroll = '/payroll.xlsx?month=2023-01';
const profile = {
  enabled: true, timeRole: 'employee', supervisorId: null, rateCents: 2055, assistantAllowed: false,
};

async function actor(name: string, role: IUser['role'] = 'learner') {
  const email = `${name}@example.com`;
  const user = await User.create({ name, email, normalizedEmail: email, role, status: 'active' });
  const auth = () => `Bearer ${signAccessToken(user)}`;
  const get = (path: string) => request(app).get(base + path).set('Authorization', auth());
  const post = (path: string, body: object) => request(app).post(base + path).set('Authorization', auth()).send(body);
  return {
    id: user.id as string, get, post,
    put: (path: string, body: object) => request(app).put(base + path).set('Authorization', auth()).send(body),
    approve: (id: string, revision = 0) => post(`/entries/${id}/review`, { decision: 'approve', revision }),
    month: async (month = '2023-01') => (await get(`?month=${month}`).expect(200)).body.data,
    submit: async (body = entry) => (await post('/entries', body).expect(201)).body.data,
  };
}

type Actor = Awaited<ReturnType<typeof actor>>;
let admin: Actor, manager: Actor, supervisor: Actor, employee: Actor;

beforeAll(async () => {
  await connectDatabase();
  app = createApp();
});

beforeEach(async () => {
  [admin, manager, supervisor, employee] = await Promise.all([
    actor('admin', 'admin'), actor('manager'), actor('supervisor'), actor('employee'),
  ]);
  await admin.put('/projects', { projects: [project, 'Remote'] }).expect(200);
  await admin.put(`/users/${manager.id}`, { ...profile, timeRole: 'manager' }).expect(200);
  await admin.put(`/users/${supervisor.id}`, { ...profile, timeRole: 'supervisor' }).expect(200);
  await admin.put(`/users/${employee.id}`, { ...profile, supervisorId: supervisor.id }).expect(200);
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('time tracking permissions and setup', () => {
  it('requires explicit time enrollment, independently of training roles, and reserves setup for admins', async () => {
    const instructor = await actor('instructor', 'instructor');
    await request(app).get(base + '?month=2023-01').expect(401);
    expect(await instructor.month()).toMatchObject({ enabled: false, canManage: false, canReview: false });
    expect(await employee.month()).toMatchObject({
      enabled: true, isAdmin: false, canManage: false, canReview: false, assistantAllowed: false,
      projects: [project, 'Remote'],
    });
    expect(await supervisor.month()).toMatchObject({ enabled: true, canManage: false, canReview: true });
    expect(await manager.month()).toMatchObject({ enabled: true, canManage: true, canReview: true });
    expect(await admin.month()).toMatchObject({ enabled: false, isAdmin: true, canManage: true, canReview: true });
    await instructor.post('/entries', entry).expect(403);
    await instructor.post('/check-in', { project }).expect(403);
    await manager.get('/setup').expect(403);
    await manager.put('/projects', { projects: ['Other'] }).expect(403);
    await employee.put(`/users/${employee.id}`, { ...profile, timeRole: 'manager' }).expect(403);
    await employee.get(payroll).expect(403);
    await supervisor.get(payroll).expect(403);
    const setup = (await admin.get('/setup').expect(200)).body.data;
    expect(setup.projects).toEqual([project, 'Remote']);
    expect(setup.users).toContainEqual(expect.objectContaining({
      id: employee.id, ...profile, supervisorId: supervisor.id,
    }));
  });

  it('rejects duplicate projects, invalid supervisors and invalid rates without overwriting existing settings', async () => {
    await admin.put('/projects', { projects: [project, ' FRANKFURT '] }).expect(422);
    const target = `/users/${employee.id}`;
    await admin.put(target, { ...profile, supervisorId: employee.id }).expect(422);
    await admin.put(`/users/${manager.id}`, { ...profile, supervisorId: employee.id }).expect(422);
    await admin.put(target, { ...profile, rateCents: -1 }).expect(422);
    await admin.put(target, { ...profile, rateCents: 25.5 }).expect(422);
    await employee.submit();
    expect(await supervisor.month()).toMatchObject({
      projects: [project, 'Remote'], team: [{ userId: employee.id }],
    });
  });

  it('limits supervisors to current team members, even after reassignment, and blocks self-approval', async () => {
    const other = await actor('other');
    await admin.put(`/users/${other.id}`, profile).expect(200);
    const mine = await employee.submit();
    const theirs = await other.submit();
    const own = await manager.submit();
    expect((await employee.month()).team).toEqual([]);
    expect((await supervisor.month()).team).toEqual([expect.objectContaining({ id: mine.id })]);
    const overview = await manager.month();
    expect(overview.team).toHaveLength(2);
    expect(overview.shifts).toEqual([expect.objectContaining({ id: own.id })]);
    await employee.approve(theirs.id).expect(403);
    await supervisor.approve(theirs.id).expect(403);
    await manager.approve(own.id).expect(403);
    await admin.put(`/users/${employee.id}`, profile).expect(200);
    expect((await supervisor.month()).team).toEqual([]);
    await supervisor.approve(mine.id).expect(403);
    await manager.approve(mine.id).expect(200);
    await admin.approve(own.id).expect(200);
  });
});

describe('shift timing and conflicts', () => {
  it('checks projects and dates on the server and rejects user-supplied ownership or pay', async () => {
    await employee.get('?month=2023-13').expect(422);
    await employee.post('/check-in', { project: 'Unknown' }).expect(422);
    for (const changes of [
      { project: 'Unknown' }, { userId: supervisor.id }, { amountCents: 1 }, { source: 'assistant' },
      { end: entry.start }, { end: '2023-01-04T08:01' }, { end: '2023-02-29T11:00' },
      { start: '2023-03-26T02:30', end: '2023-03-26T09:00' },
      { start: '2023-10-29T02:30', end: '2023-10-29T09:00' },
      { start: '2099-01-02T08:00', end: '2099-01-02T17:00' },
    ]) await employee.post('/entries', { ...entry, ...changes }).expect(422);
    expect((await employee.month()).shifts).toEqual([]);
  });

  it('uses the Berlin start month, subtracts at most one hour and pays elapsed time across DST', async () => {
    await employee.submit({ project, start: '2023-01-01T00:15', end: '2023-01-01T00:35' });
    await employee.submit({ project, start: '2023-01-31T22:00', end: '2023-02-01T06:00' });
    expect((await employee.month()).shifts).toMatchObject([
      { startAt: '2023-01-31T21:00:00.000Z', endAt: '2023-02-01T05:00:00.000Z', breakMinutes: 60, paidMinutes: 420 },
      { startAt: '2022-12-31T23:15:00.000Z', breakMinutes: 20, paidMinutes: 0 },
    ]);
    expect((await employee.month('2023-02')).shifts).toEqual([]);
    const spring = await employee.submit({ project, start: '2023-03-26T01:00', end: '2023-03-26T05:00' });
    const autumn = await employee.submit({ project, start: '2023-10-29T01:00', end: '2023-10-29T05:00' });
    expect(spring.paidMinutes).toBe(120);
    expect(autumn.paidMinutes).toBe(240);
  });

  it('allows only one concurrent check-in and keeps the open shift available across months', async () => {
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2023-01-31T21:00:27Z'));
    const results = await Promise.all([employee.post('/check-in', { project }), employee.post('/check-in', { project })]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    const id = results.find(r => r.status === 201)!.body.data.id;
    clock.mockReturnValue(Date.parse('2023-02-01T06:00:44Z'));
    expect((await employee.month('2023-02')).openShift).toMatchObject({ id, source: 'clock', status: 'open' });
    await manager.post('/check-out', { id }).expect(409);
    await admin.put(`/users/${employee.id}`, { ...profile, enabled: false }).expect(409);
    await employee.post('/check-out', { id }).expect(200);
    await employee.post('/check-out', { id }).expect(409);
    expect(await employee.month()).toMatchObject({
      openShift: null, shifts: [{ id, status: 'pending', source: 'clock', revision: 1, paidMinutes: 480, breakMinutes: 60 }],
    });
  });

  it('allows a forgotten open shift to be closed manually, even if the project was retired', async () => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2023-01-03T07:00:00Z'));
    const { id } = (await employee.post('/check-in', { project }).expect(201)).body.data;
    vi.restoreAllMocks();
    await admin.put('/projects', { projects: ['Remote'] }).expect(200);
    await employee.put(`/entries/${id}`, entry).expect(200);
    expect((await employee.month()).shifts).toMatchObject([{ id, source: 'manual', status: 'pending', revision: 1 }]);
  });

  it('commits only one of two overlapping submissions and accepts adjacent shifts', async () => {
    const results = await Promise.all([employee.post('/entries', entry), employee.post('/entries', entry)]);
    expect(results.map(r => r.status).sort()).toEqual([201, 409]);
    await employee.post('/entries', { ...entry, project: 'Remote', start: '2023-01-03T15:00' }).expect(409);
    await employee.submit({ project, start: entry.end, end: '2023-01-03T19:00' });
    expect((await employee.month()).shifts).toHaveLength(2);
  });
});

describe('review and payroll', () => {
  it('commits only one of two simultaneous reviews of the same revision', async () => {
    const { id } = await employee.submit();
    const results = await Promise.all([manager.approve(id), supervisor.approve(id)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect((await employee.month()).shifts).toMatchObject([{ id, status: 'approved', revision: 1 }]);
    expect(await AuditLog.countDocuments({ targetId: id, action: 'time.approved' })).toBe(1);
  });

  it('requires a return reason and fresh revision after correction, and records the review trail', async () => {
    const { id } = await employee.submit();
    const path = `/entries/${id}`;
    const decision = { decision: 'return', revision: 0 };
    await employee.put(path, entry).expect(409);
    await supervisor.post(path + '/review', decision).expect(422);
    await supervisor.post(path + '/review', { ...decision, reason: 'Correct the end time' }).expect(200);
    expect((await employee.month()).shifts).toMatchObject([
      { id, status: 'returned', revision: 1, reason: 'Correct the end time', reviewerName: 'supervisor' },
    ]);
    await manager.put(path, entry).expect(409);
    await employee.put(path, { ...entry, end: '2023-01-03T16:30' }).expect(200);
    expect((await employee.month()).shifts).toMatchObject([
      { id, status: 'pending', revision: 2, paidMinutes: 450, reason: '', reviewerName: '' },
    ]);
    await supervisor.approve(id, 0).expect(409);
    await supervisor.approve(id, 2).expect(200);
    await employee.put(path, entry).expect(409);
    await manager.approve(id, 3).expect(409);
    const records = await AuditLog.find({ targetId: id }).sort({ _id: 1 });
    expect(records.map(r => r.action)).toEqual(['time.submitted', 'time.returned', 'time.submitted', 'time.approved']);
  });

  it('requires a rate, protects pay details, and exports only approved shifts at their locked rates', async () => {
    await admin.put(`/users/${employee.id}`, { ...profile, supervisorId: supervisor.id, rateCents: null }).expect(200);
    const { id } = await employee.submit({ ...entry, end: '2023-01-03T13:15' });
    await supervisor.approve(id).expect(409);
    await admin.put(`/users/${employee.id}`, { ...profile, supervisorId: supervisor.id, rateCents: 2101 }).expect(200);
    await supervisor.approve(id).expect(200);
    await employee.submit({ project, start: '2023-01-04T08:00', end: '2023-01-04T17:00' });
    await admin.put(`/users/${employee.id}`, { ...profile, supervisorId: supervisor.id, rateCents: 3000 }).expect(200);
    for (const visible of [(await employee.month()).shifts, (await supervisor.month()).team]) {
      expect(visible).toHaveLength(2);
      expect(JSON.stringify(visible)).not.toMatch(/rateCents|amountCents/);
    }
    expect((await manager.month()).team).toContainEqual(expect.objectContaining({
      id, status: 'approved', paidMinutes: 255, rateCents: 2101, amountCents: 8929,
    }));
    const response = await manager.get(payroll).responseType('blob').expect(200);
    expect(response.headers['content-type']).toContain('spreadsheetml.sheet');
    const book = await new ExcelJS.Workbook().xlsx.load(Uint8Array.from(response.body).buffer);
    expect(book.getWorksheet('Shifts')!.rowCount).toBe(4);
    expect(book.getWorksheet('Shifts')!.getCell('I4').value).toBe(21.01);
    expect(book.getWorksheet('Summary')!.getCell('G4').value).toBe(89.29);
  });
});
