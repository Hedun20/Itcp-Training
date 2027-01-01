import type { Express } from 'express';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../src/app';
import { connectDatabase } from '../src/config/database';
import { AuditLog } from '../src/models/AuditLog';
import { TimeAccount, TimePairing, TimeProjects } from '../src/models/TimeAccount';
import { User, type UserDocument } from '../src/models/User';
import { signAccessToken } from '../src/services/tokenService';

const base = '/api/v1/time';
const path = base + '/assistant';
const browser = path + '/browser';
const entry = { project: 'Remote', start: '2025-01-02T08:00', end: '2025-01-02T17:00' };
let app: Express;
let owner: UserDocument;
let admin: UserDocument;
const auth = (user: UserDocument) => 'Bearer ' + signAccessToken(user);

beforeAll(async () => {
  await connectDatabase();
});

beforeEach(async () => {
  app = createApp();
  owner = await User.create({ name: 'Owner', email: 'owner@example.test', normalizedEmail: 'owner@example.test', status: 'active' });
  admin = await User.create({ name: 'Admin', email: 'admin@example.test', normalizedEmail: 'admin@example.test', role: 'admin', status: 'active' });
  await TimeAccount.create({ _id: owner._id, enabled: true, assistantAllowed: true, rateCents: 5000 });
  await TimeProjects.create({ _id: 'active', projects: ['Remote'] });
});

async function challenge() {
  const agent = request.agent(app);
  const response = await agent.post(browser + '/request').send({}).expect(201);
  const code = response.body.data.code as string;
  const cookie = response.headers['set-cookie']![0]!;
  expect(cookie).toContain('HttpOnly');
  expect(cookie).toContain('SameSite=Strict');
  expect(cookie).toContain('Path=' + browser);
  const token = cookie.split(';')[0]!.split('=')[1]!;
  const stored = JSON.stringify(await TimePairing.find().lean());
  expect(stored).not.toContain(code);
  expect(stored).not.toContain(token);
  const pair = () => request(app).post(path + '/pair').set('Authorization', auth(owner)).send({ code });
  return { agent, pair, code, token };
}

describe('assistant pairing', () => {
  it('requires explicit consent, consumes a code once and only adds pending entries for the owner', async () => {
    const { agent, pair, code, token } = await challenge();
    await agent.post(browser + '/entries').send(entry).expect(403);
    await agent.post(path + '/pair').send({ code }).expect(401);
    await pair().expect(200);
    await pair().expect(422);
    const status = (await agent.get(browser).expect(200)).body.data;
    expect(status).toEqual({ paired: true, name: owner.name, projects: ['Remote'], expiresAt: expect.any(String) });
    await agent.get(base + '?month=2025-01').expect(401);
    await agent.get(base + '/payroll.xlsx?month=2025-01').expect(401);
    await agent.post(browser + '/entries').send({ ...entry, userId: admin.id }).expect(422);
    await agent.post(browser + '/entries').send({ ...entry, status: 'approved' }).expect(422);
    await agent.post(browser + '/entries').set('Origin', 'https://other.invalid').send(entry).expect(403);
    await agent.post(browser + '/entries').type('form').send(entry).expect(403);
    const result = await agent.post(browser + '/entries').send(entry).expect(201);
    expect(result.body.data).toMatchObject({ status: 'pending', paidMinutes: 480, breakMinutes: 60 });
    await agent.post(browser + '/entries').send(entry).expect(409);
    await agent.post(base + '/entries/' + result.body.data.id + '/review').send({ decision: 'approve', revision: 0 }).expect(401);
    const account = await TimeAccount.findById(owner.id).select('+assistantHash').lean();
    expect(account!.shifts).toMatchObject([{ source: 'assistant', status: 'pending' }]);
    expect(account!.assistantHash).toBeTruthy();
    expect(account!.assistantHash).not.toBe(token);
    const audit = await AuditLog.find().lean();
    expect(audit).toContainEqual(expect.objectContaining({ action: 'time.submitted', metadata: { source: 'assistant', revision: 0 } }));
    expect(JSON.stringify(audit)).not.toContain(code);
    expect(JSON.stringify(audit)).not.toContain(token);
    await request(app).delete(path).set('Authorization', auth(owner)).expect(204);
    await agent.post(browser + '/entries').send(entry).expect(403);
  });

  it('enforces expiry even before TTL cleanup and only permits one active browser', async () => {
    const expired = await challenge();
    await TimePairing.updateMany({}, { expiresAt: new Date(0) });
    await expired.pair().expect(422);
    const first = await challenge();
    await first.pair().expect(200);
    const second = await challenge();
    await second.pair().expect(200);
    await first.agent.post(browser + '/entries').send(entry).expect(403);
    await TimeAccount.updateOne({ _id: owner.id }, { assistantExpires: new Date(0) });
    await second.agent.post(browser + '/entries').send(entry).expect(403);
  });

  it('rejects pairing without an admin grant and revokes existing sessions when access is removed', async () => {
    const { agent, pair } = await challenge();
    const grant = (assistantAllowed: boolean) => request(app).put(base + '/users/' + owner.id).set('Authorization', auth(admin)).send({
      enabled: true, timeRole: 'employee', assistantAllowed, supervisorId: null, rateCents: 5000,
    });
    await grant(false).expect(200);
    await pair().expect(403);
    await grant(true).expect(200);
    await pair().expect(200);
    await grant(false).expect(200);
    await grant(true).expect(200);
    await agent.post(browser + '/entries').send(entry).expect(403);
  });

  it('does not restore prior browser access when a Training account is reactivated', async () => {
    const { agent, pair } = await challenge();
    await pair().expect(200);
    for (const status of ['disabled', 'active']) {
      await request(app).patch('/api/v1/users/' + owner.id).set('Authorization', auth(admin)).send({ status }).expect(200);
      await agent.post(browser + '/entries').send(entry).expect(403);
    }
  });
});
