import { Schema, model, Document, Types } from 'mongoose';

/**
 * Key/value store for dashboard-managed configuration: one document per
 * settings section ("general", "payments", ... "shipping") plus small job
 * markers (e.g. the last daily summary date).
 */
export interface ISetting extends Document {
  key: string;
  value: Record<string, unknown>;
  updatedBy?: Types.ObjectId | null;
  createdAt: Date;
  updatedAt: Date;
}

const settingSchema = new Schema<ISetting>(
  {
    key: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
    value: { type: Schema.Types.Mixed, default: {} },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true, versionKey: false, minimize: false }
);

export const Setting = model<ISetting>('Setting', settingSchema);
