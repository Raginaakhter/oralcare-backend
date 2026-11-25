import { Schema, model, Document, Types } from 'mongoose';
import { ASSIGNABLE_PERMISSIONS, Permission } from '../config/permissions.config';

/**
 * Custom roles, plus saved edits to the editable built-in ones (manager, sales).
 * "admin" and "user" are fixed in code and never stored here.
 */
export interface IRole extends Document {
  _id: Types.ObjectId;
  key: string;
  name: string;
  description?: string;
  permissions: Permission[];
  createdBy?: Types.ObjectId;
  updatedBy?: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const roleSchema = new Schema<IRole>(
  {
    key: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      match: /^[a-z][a-z0-9-]{1,39}$/,
    },
    name: { type: String, required: true, trim: true, maxlength: 60 },
    description: { type: String, trim: true, maxlength: 300 },
    permissions: { type: [{ type: String, enum: ASSIGNABLE_PERMISSIONS }], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

export const Role = model<IRole>('Role', roleSchema);
