import { Schema, model, Document, Types } from 'mongoose';

/**
 * A role key: "admin", "user" (customer), a built-in staff role such as
 * "manager" / "sales", or a custom role created by an admin (see Role model).
 */
export type UserRole = string;

export interface IUser extends Document {
  _id: Types.ObjectId;
  fullName: string;
  email: string;
  password: string;
  role: UserRole;
  isEmailVerified: boolean;
  phone?: string;
  avatar?: string;
  passwordChangedAt?: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

const userSchema = new Schema<IUser>(
  {
    fullName: { type: String, required: true, trim: true, minlength: 2, maxlength: 100 },
    email: {
      type: String,
      required: true,
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    password: { type: String, required: true, select: false },
    // Validated against built-in + custom roles in role.service when assigned.
    role: { type: String, default: 'user', trim: true, lowercase: true, index: true },
    isEmailVerified: { type: Boolean, default: false },
    phone: { type: String, trim: true, maxlength: 20 },
    avatar: { type: String, trim: true, maxlength: 2048 },
    passwordChangedAt: { type: Date, default: null },
  },
  {
    timestamps: true,
    toJSON: {
      transform(_doc, ret) {
        delete (ret as Record<string, unknown>).password;
        delete (ret as Record<string, unknown>).__v;
        return ret;
      },
    },
  }
);

export const User = model<IUser>('User', userSchema);
