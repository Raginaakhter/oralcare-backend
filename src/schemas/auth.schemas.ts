import { z } from 'zod';
import { imageRef } from './shared.schemas';

const strongPassword = z
  .string()
  .min(8)
  .max(128)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), {
    message: 'Password must include upper case, lower case, and a digit',
  });

export const registerSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(254),
  password: strongPassword,
});

const email = z.string().trim().toLowerCase().email();
const otp = z.string().trim().regex(/^\d{6}$/, 'Code must be 6 digits');

export const forgotPasswordSchema = z.object({ email });
export const verifyResetOtpSchema = z.object({ email, otp });
export const resetPasswordSchema = z.object({ email, otp, password: strongPassword });

export const loginSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
  password: z.string().min(1).max(128),
});

export const verifyEmailSchema = z.object({
  token: z.string().trim().min(16).max(256),
});

export const resendVerificationSchema = z.object({
  email: z.string().trim().toLowerCase().email(),
});

export const updateProfileSchema = z
  .object({
    fullName: z.string().trim().min(2).max(100).optional(),
    phone: z
      .union([z.literal(''), z.string().trim().regex(/^\+?[0-9][0-9\s-]{6,18}$/, 'Must be a valid phone number')])
      .optional(),
    avatar: z.union([z.literal(''), imageRef]).optional(),
    /** Changing the email needs the current password and a new verification. */
    email: z.string().trim().toLowerCase().email().max(254).optional(),
    currentPassword: z.string().min(1).max(128).optional(),
  })
  .strict()
  .refine((v) => Object.keys(v).some((k) => k !== 'currentPassword'), {
    message: 'At least one field must be provided',
  });

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1).max(128),
    newPassword: strongPassword,
    /** Sign out every other device (default true). */
    signOutOtherSessions: z.boolean().default(true),
  })
  .refine((v) => v.currentPassword !== v.newPassword, {
    message: 'New password must be different from the current one',
    path: ['newPassword'],
  });

export type UpdateProfileInput = z.infer<typeof updateProfileSchema>;
export type ChangePasswordInput = z.infer<typeof changePasswordSchema>;
export type RegisterInput = z.infer<typeof registerSchema>;
export type LoginInput = z.infer<typeof loginSchema>;
export type VerifyEmailInput = z.infer<typeof verifyEmailSchema>;
export type ResendVerificationInput = z.infer<typeof resendVerificationSchema>;
