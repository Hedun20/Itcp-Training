import { model, Schema, type HydratedDocument, type Types } from 'mongoose';

export const TIME_ROLES = ['employee', 'supervisor', 'manager'] as const;

export interface Shift {
  _id: Types.ObjectId;
  revision: number;
  project: string;
  source: 'clock' | 'manual' | 'assistant';
  startAt: Date;
  endAt: Date | null;
  breakMinutes: number;
  paidMinutes: number;
  status: 'open' | 'pending' | 'approved' | 'returned';
  reviewedBy?: Types.ObjectId;
  reviewedAt?: Date;
  reviewerName?: string;
  reason?: string;
  rateCents?: number;
  amountCents?: number;
}

export interface TimeAccountData {
  _id: Types.ObjectId;
  enabled: boolean;
  timeRole: (typeof TIME_ROLES)[number];
  supervisorId: Types.ObjectId | null;
  rateCents: number | null;
  assistantAllowed: boolean;
  assistantHash?: string;
  assistantExpires?: Date;
  shifts: Shift[];
}

const shift = new Schema<Shift>({
  revision: { type: Number, default: 0 },
  project: { type: String, required: true, maxlength: 100 },
  source: { type: String, required: true, enum: ['clock', 'manual', 'assistant'] },
  startAt: { type: Date, required: true },
  endAt: { type: Date, default: null },
  breakMinutes: { type: Number, min: 0, max: 60, default: 0 },
  paidMinutes: { type: Number, min: 0, default: 0 },
  status: { type: String, required: true, enum: ['open', 'pending', 'approved', 'returned'] },
  reviewedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  reviewedAt: Date,
  reviewerName: String,
  reason: { type: String, maxlength: 500 },
  rateCents: Number,
  amountCents: Number,
});

// Use the Training user ID as the account ID. One versioned document per employee
// makes overlap, rate, team and approval checks atomic on standalone MongoDB.
const account = new Schema<TimeAccountData>({
  _id: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  enabled: { type: Boolean, default: false },
  timeRole: { type: String, enum: TIME_ROLES, default: 'employee' },
  supervisorId: { type: Schema.Types.ObjectId, ref: 'User', index: true, default: null },
  rateCents: { type: Number, min: 1, default: null },
  assistantAllowed: { type: Boolean, default: false },
  assistantHash: { type: String, select: false, unique: true, sparse: true },
  assistantExpires: Date,
  shifts: [shift],
}, { optimisticConcurrency: true, timestamps: true });
account.index({ 'shifts._id': 1 });
account.index({ 'shifts.startAt': 1 });

export const TimeAccount = model<TimeAccountData>('TimeAccount', account);
export type TimeDocument = HydratedDocument<TimeAccountData>;

export const TimeProjects = model('TimeProjects', new Schema({
  _id: { type: String, required: true },
  projects: { type: [String], default: [] },
}));

export const TimePairing = model('TimePairing', new Schema({
  codeHash: { type: String, required: true, unique: true },
  browserHash: { type: String, required: true, unique: true },
  expiresAt: { type: Date, required: true, index: { expireAfterSeconds: 0 } },
}));

export async function revokeTimeAssistant(userId: Types.ObjectId) {
  await TimeAccount.updateOne({ _id: userId }, {
    $unset: { assistantHash: 1, assistantExpires: 1 }, $inc: { __v: 1 },
  });
}
