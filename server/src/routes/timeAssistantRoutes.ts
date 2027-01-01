import { createHash, randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { getEnv } from '../config/env';
import { authenticate } from '../middleware/auth';
import { validate } from '../middleware/validate';
import { revokeTimeAssistant, TimeAccount, TimePairing } from '../models/TimeAccount';
import { User } from '../models/User';
import { recordAudit } from '../services/auditService';
import { changeDraft } from '../services/timeSchedule';
import { employee, projects, saveAccount, submitEntry } from '../services/timeService';
import { AppError } from '../utils/AppError';
import { asyncHandler } from '../utils/asyncHandler';

const router = Router();
const cookie = 'itcp_time_browser';
const path = '/api/v1/time/assistant/browser';
const lifetime = 30 * 24 * 60 * 60 * 1000;
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const limited = (limit: number) => rateLimit({
  windowMs: 10 * 60_000, limit, standardHeaders: 'draft-7', legacyHeaders: false,
  handler: (_req, _res, next) => next(new AppError(429, 'TOO_MANY_REQUESTS', 'Try again in ten minutes.')),
});

function browserHash(request: Request) {
  const value = request.cookies[cookie];
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value) ? hash(value) : undefined;
}

async function paired(request: Request) {
  const digest = browserHash(request);
  if (!digest) return null;
  const account = await TimeAccount.findOne({
    assistantHash: digest, assistantExpires: { $gt: new Date() }, enabled: true, assistantAllowed: true,
  });
  if (!account) return null;
  const owner = await User.findOne({ _id: account._id, status: 'active' }).select('name').lean();
  return owner ? { account, owner } : null;
}

// This path has no Training session privileges. The opaque cookie is scoped
// here and only the owner can bind it using an authenticated Training session.
router.use('/browser', (request, _response, next) => {
  const origin = request.get('origin');
  if ((origin && !getEnv().allowedOrigins.includes(origin)) ||
      (request.method !== 'GET' && !request.is('application/json'))) {
    return next(new AppError(403, 'FORBIDDEN', 'Use the ITCP time assistant page.'));
  }
  next();
});

router.get('/browser', asyncHandler(async (request, response) => {
  const pair = await paired(request);
  response.json({ data: pair ? {
    paired: true, name: pair.owner.name, projects: await projects(), expiresAt: pair.account.assistantExpires,
    schedule: pair.account.schedule,
  } : { paired: false } });
}));

router.post('/browser/request', limited(20), validate({ body: z.object({}).strict() }), asyncHandler(async (request, response) => {
  if (await paired(request)) throw new AppError(409, 'PAIRED', 'This browser is already paired.');
  const old = browserHash(request);
  if (old) await TimePairing.deleteOne({ browserHash: old });
  const token = randomBytes(32).toString('hex');
  const code = randomBytes(6).toString('hex').toUpperCase();
  const expiresAt = new Date(Date.now() + 10 * 60_000);
  await TimePairing.create({ codeHash: hash(code), browserHash: hash(token), expiresAt });
  const env = getEnv();
  response.cookie(cookie, token, {
    httpOnly: true, secure: env.COOKIE_SECURE ?? env.NODE_ENV === 'production', sameSite: 'strict', path, maxAge: lifetime,
  });
  response.status(201).json({ data: { code, expiresAt } });
}));

router.post('/browser/entries', limited(120), asyncHandler(async (request, response) => {
  const pair = await paired(request);
  if (!pair) throw new AppError(403, 'PAIR_REQUIRED', 'This browser needs to be paired again.');
  if (pair.account.schedule) {
    throw new AppError(403, 'DRAFT_ONLY', 'This employee uses a monthly schedule. Only draft corrections are allowed.');
  }
  response.status(201).json({ data: await submitEntry(request, pair.account, 'assistant') });
}));

router.put('/browser/days/:date', limited(120), asyncHandler(async (request, response) => {
  const pair = await paired(request);
  if (!pair) throw new AppError(403, 'PAIR_REQUIRED', 'This browser needs to be paired again.');
  if (!pair.account.schedule?.active) throw new AppError(403, 'NO_SCHEDULE', 'There is no active schedule.');
  response.json({ data: await changeDraft(request, pair.account, 'assistant') });
}));

router.use(authenticate);
router.get('/', asyncHandler(async (request, response) => {
  const account = await employee(request);
  const expires = account.assistantExpires;
  response.json({ data: { expiresAt: account.assistantAllowed && expires && expires > new Date() ? expires : null } });
}));

router.post('/pair', limited(20), validate({ body: z.object({ code: z.string().regex(/^[A-F0-9]{12}$/i) }).strict() }),
  asyncHandler(async (request, response) => {
    const account = await employee(request);
    if (!account.assistantAllowed) throw new AppError(403, 'FORBIDDEN', 'Assistant pairing is not enabled.');
    const pair = await TimePairing.findOneAndDelete({
      codeHash: hash(request.body.code.toUpperCase()), expiresAt: { $gt: new Date() },
    });
    if (!pair) throw new AppError(422, 'BAD_CODE', 'This code is invalid, expired or already used.');
    account.assistantHash = pair.browserHash;
    account.assistantExpires = new Date(pair.expiresAt.getTime() - 10 * 60_000 + lifetime);
    await saveAccount(account);
    await recordAudit(request, 'time.assistant_paired', 'user', account._id, { expiresAt: account.assistantExpires });
    response.json({ data: { expiresAt: account.assistantExpires } });
  }),
);

router.delete('/', asyncHandler(async (request, response) => {
  await revokeTimeAssistant(request.user!._id);
  await recordAudit(request, 'time.assistant_revoked', 'user', request.user!._id);
  response.status(204).end();
}));

export { router as timeAssistantRoutes };
