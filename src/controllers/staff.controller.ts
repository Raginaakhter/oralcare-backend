import { Request } from 'express';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { asString, asPositiveInt, requireObjectIdParam } from '../utils/query';
import * as roles from '../services/role.service';

const roleParam = (req: Request): string => {
  const key = asString(req.params.key)?.toLowerCase();
  if (!key) throw new AppError('Role key required', 400);
  return key;
};

const userQuery = (req: Request) => ({
  role: asString(req.query.role)?.toLowerCase(),
  search: asString(req.query.search),
  page: asPositiveInt(req.query.page, 1),
  limit: asPositiveInt(req.query.limit, 20),
});

// ---- Permissions & roles ----

export const listPermissions = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: roles.listPermissions() });
});

export const listRoles = asyncHandler(async (_req, res) => {
  res.json({ success: true, data: await roles.listRoles() });
});

export const getRole = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await roles.getRole(roleParam(req)) });
});

export const createRole = asyncHandler(async (req, res) => {
  const role = await roles.createRole(req.body, req.user!.id);
  res.status(201).json({ success: true, message: 'Role created', data: role });
});

export const updateRole = asyncHandler(async (req, res) => {
  const role = await roles.updateRole(roleParam(req), req.body, req.user!.id);
  res.json({ success: true, message: 'Role updated', data: role });
});

export const deleteRole = asyncHandler(async (req, res) => {
  await roles.deleteRole(roleParam(req));
  res.json({ success: true, message: 'Role deleted' });
});

// ---- Users (staff management, admin only) ----

export const listUsers = asyncHandler(async (req, res) => {
  const type = asString(req.query.type);
  if (type && type !== 'staff' && type !== 'customer') {
    throw new AppError('type must be "staff" or "customer"', 400);
  }
  res.json({ success: true, data: await roles.listUsers({ ...userQuery(req), type: type as 'staff' | 'customer' | undefined }) });
});

export const getUser = asyncHandler(async (req, res) => {
  res.json({ success: true, data: await roles.getUser(requireObjectIdParam(req.params.id, 'user id')) });
});

export const createUser = asyncHandler(async (req, res) => {
  const user = await roles.createUser(req.body);
  res.status(201).json({ success: true, message: 'Account created', data: user });
});

export const updateUser = asyncHandler(async (req, res) => {
  const user = await roles.updateUser(requireObjectIdParam(req.params.id, 'user id'), req.body, req.user!.id);
  res.json({ success: true, message: 'User updated', data: user });
});

// ---- Customers (read-only, e.g. for sales staff) ----

export const listCustomers = asyncHandler(async (req, res) => {
  const q = userQuery(req);
  res.json({ success: true, data: await roles.listUsers({ search: q.search, page: q.page, limit: q.limit, type: 'customer' }) });
});

export const getCustomer = asyncHandler(async (req, res) => {
  const user = await roles.getUser(requireObjectIdParam(req.params.id, 'customer id'));
  if (user.role !== 'user') throw new AppError('Customer not found', 404);
  res.json({ success: true, data: user });
});
