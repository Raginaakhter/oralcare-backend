import { z } from 'zod';

const roleKey = z
  .string()
  .trim()
  .toLowerCase()
  .regex(/^[a-z][a-z0-9-]{1,39}$/, '2-40 characters: lowercase letters, digits and dashes');

const permissionList = z.array(z.string().trim()).max(50);

export const createRoleSchema = z.object({
  key: roleKey.optional(),
  name: z.string().trim().min(2).max(60),
  description: z.string().trim().max(300).optional(),
  permissions: permissionList.default([]),
});

export const updateRoleSchema = z
  .object({
    name: z.string().trim().min(2).max(60),
    description: z.string().trim().max(300),
    permissions: permissionList,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });

const strongPassword = z
  .string()
  .min(8)
  .max(128)
  .refine((v) => /[a-z]/.test(v) && /[A-Z]/.test(v) && /\d/.test(v), {
    message: 'Password must include upper case, lower case, and a digit',
  });

export const createUserSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email: z.string().trim().toLowerCase().email().max(254),
  password: strongPassword,
  role: roleKey,
});

export const updateUserSchema = z
  .object({
    fullName: z.string().trim().min(2).max(100),
    role: roleKey,
  })
  .partial()
  .refine((v) => Object.keys(v).length > 0, { message: 'At least one field must be provided' });
