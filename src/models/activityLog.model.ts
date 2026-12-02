import { Schema, model, Document, Types } from 'mongoose';

export const ACTIVITY_AREAS = [
  'orders',
  'catalog',
  'content',
  'marketing',
  'customers',
  'finance',
  'support',
  'staff',
  'auth',
  'settings',
  'other',
] as const;
export type ActivityArea = (typeof ACTIVITY_AREAS)[number];

/** One staff action (create / update / delete / sign-in ...). */
export interface IActivityLog extends Document {
  _id: Types.ObjectId;
  actor?: Types.ObjectId | null;
  actorName: string;
  actorEmail?: string;
  actorRole: string;
  action: string;
  area: ActivityArea;
  method: string;
  path: string;
  /** Human-readable thing acted on (id, order number, ...). */
  target?: string;
  targetId?: string;
  statusCode?: number;
  ip?: string;
  userAgent?: string;
  meta?: Record<string, unknown>;
  createdAt: Date;
}

const activityLogSchema = new Schema<IActivityLog>(
  {
    actor: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    actorName: { type: String, required: true, maxlength: 120 },
    actorEmail: { type: String, maxlength: 254 },
    actorRole: { type: String, required: true, maxlength: 60 },
    action: { type: String, required: true, maxlength: 200 },
    area: { type: String, enum: ACTIVITY_AREAS, default: 'other' },
    method: { type: String, maxlength: 10 },
    path: { type: String, maxlength: 500 },
    target: { type: String, maxlength: 200 },
    targetId: { type: String, maxlength: 64 },
    statusCode: Number,
    ip: { type: String, maxlength: 64 },
    userAgent: { type: String, maxlength: 300 },
    meta: { type: Schema.Types.Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false }, versionKey: false }
);

activityLogSchema.index({ createdAt: -1 });
activityLogSchema.index({ actor: 1, createdAt: -1 });
activityLogSchema.index({ area: 1, createdAt: -1 });
// Kept for one year.
activityLogSchema.index({ createdAt: 1 }, { expireAfterSeconds: 365 * 86_400 });

export const ActivityLog = model<IActivityLog>('ActivityLog', activityLogSchema);
