import { FilterQuery, Types } from 'mongoose';
import { Role } from '../models/role.model';
import { User, IUser } from '../models/user.model';
import {
  ADMIN_ROLE,
  ALL_PERMISSIONS,
  ASSIGNABLE_PERMISSIONS,
  BUILT_IN_ROLES,
  CUSTOMER_ROLE,
  PERMISSION_DEFS,
  Permission,
} from '../config/permissions.config';
import { TTLCache } from '../utils/cache';
import { AppError } from '../utils/AppError';
import { escapeRegex } from '../utils/escapeRegex';
import { hashPassword } from '../utils/password';
import { slugify } from '../utils/slug';
import { pageParams, paginated, Paginated } from '../utils/query';

// ---------------------------------------------------------------------------
// Resolving a role to its permissions (used on every authenticated request)
// ---------------------------------------------------------------------------

const permissionCache = new TTLCache<Permission[]>(30_000);

/** Permissions for a role key. Unknown roles get none. */
export const getRolePermissions = async (roleKey: string | undefined): Promise<Permission[]> => {
  if (!roleKey) return [];
  if (roleKey === ADMIN_ROLE) return ALL_PERMISSIONS;
  if (roleKey === CUSTOMER_ROLE) return [];
  return permissionCache.wrap(roleKey, async () => {
    const stored = await Role.findOne({ key: roleKey }).select('permissions').lean();
    if (stored) return stored.permissions;
    return BUILT_IN_ROLES[roleKey]?.permissions ?? [];
  });
};

const invalidateRoles = (): void => permissionCache.invalidate();

// ---------------------------------------------------------------------------
// Roles
// ---------------------------------------------------------------------------

export interface RoleView {
  key: string;
  name: string;
  description?: string;
  permissions: Permission[];
  isSystem: boolean;
  isBuiltIn: boolean;
  userCount: number;
}

export const listPermissions = () => PERMISSION_DEFS.map((p) => ({ ...p, assignable: ASSIGNABLE_PERMISSIONS.includes(p.key) }));

const userCounts = async (): Promise<Map<string, number>> => {
  const rows = await User.aggregate<{ _id: string; count: number }>([
    { $group: { _id: '$role', count: { $sum: 1 } } },
  ]);
  return new Map(rows.map((r) => [r._id, r.count]));
};

/** Built-in roles (with any saved edits) followed by custom roles. */
export const listRoles = async (): Promise<RoleView[]> => {
  const [stored, counts] = await Promise.all([Role.find().sort({ createdAt: 1 }).lean(), userCounts()]);
  const byKey = new Map(stored.map((r) => [r.key, r]));
  const builtIn = Object.entries(BUILT_IN_ROLES).map(([key, def]) => {
    const saved = !def.isSystem ? byKey.get(key) : undefined;
    return {
      key,
      name: saved?.name ?? def.name,
      description: saved?.description ?? def.description,
      permissions: saved?.permissions ?? def.permissions,
      isSystem: def.isSystem,
      isBuiltIn: true,
      userCount: counts.get(key) ?? 0,
    };
  });
  const custom = stored
    .filter((r) => !BUILT_IN_ROLES[r.key])
    .map((r) => ({
      key: r.key,
      name: r.name,
      description: r.description,
      permissions: r.permissions,
      isSystem: false,
      isBuiltIn: false,
      userCount: counts.get(r.key) ?? 0,
    }));
  return [...builtIn, ...custom];
};

export const getRole = async (key: string): Promise<RoleView> => {
  const role = (await listRoles()).find((r) => r.key === key);
  if (!role) throw new AppError('Role not found', 404);
  return role;
};

export const roleExists = async (key: string): Promise<boolean> =>
  !!BUILT_IN_ROLES[key] || (await Role.exists({ key })) !== null;

const cleanPermissions = (perms: string[]): Permission[] => {
  const bad = perms.filter((p) => !ASSIGNABLE_PERMISSIONS.includes(p as Permission));
  if (bad.length) {
    throw new AppError(`These permissions cannot be assigned: ${bad.join(', ')}`, 400, {
      assignable: ASSIGNABLE_PERMISSIONS,
    });
  }
  return [...new Set(perms)] as Permission[];
};

export const createRole = async (
  input: { key?: string; name: string; description?: string; permissions: string[] },
  actorId: string
): Promise<RoleView> => {
  const key = (input.key ?? slugify(input.name)).toLowerCase();
  if (!/^[a-z][a-z0-9-]{1,39}$/.test(key)) {
    throw new AppError('Role key must be 2-40 characters: lowercase letters, digits and dashes', 400);
  }
  if (BUILT_IN_ROLES[key] || (await Role.exists({ key }))) {
    throw new AppError(`A role with key "${key}" already exists`, 409);
  }
  await Role.create({
    key,
    name: input.name,
    description: input.description,
    permissions: cleanPermissions(input.permissions),
    createdBy: actorId,
    updatedBy: actorId,
  });
  invalidateRoles();
  return getRole(key);
};

export const updateRole = async (
  key: string,
  input: { name?: string; description?: string; permissions?: string[] },
  actorId: string
): Promise<RoleView> => {
  const builtIn = BUILT_IN_ROLES[key];
  if (builtIn?.isSystem) throw new AppError(`The "${builtIn.name}" role cannot be changed`, 400);
  const existing = await Role.findOne({ key });
  if (!existing && !builtIn) throw new AppError('Role not found', 404);

  const set: Record<string, unknown> = { updatedBy: new Types.ObjectId(actorId) };
  if (input.name !== undefined) set.name = input.name;
  if (input.description !== undefined) set.description = input.description;
  if (input.permissions !== undefined) set.permissions = cleanPermissions(input.permissions);

  if (existing) {
    existing.set(set);
    await existing.save();
  } else {
    // First edit of a built-in role: store it with its defaults as the base.
    await Role.create({
      key,
      name: builtIn!.name,
      description: builtIn!.description,
      permissions: builtIn!.permissions,
      createdBy: actorId,
      ...set,
    });
  }
  invalidateRoles();
  return getRole(key);
};

export const deleteRole = async (key: string): Promise<void> => {
  const builtIn = BUILT_IN_ROLES[key];
  if (builtIn) throw new AppError(`The built-in "${builtIn.name}" role cannot be deleted`, 400);
  const inUse = await User.countDocuments({ role: key });
  if (inUse) {
    throw new AppError(`${inUse} user(s) still have this role. Move them to another role first.`, 409);
  }
  const res = await Role.deleteOne({ key });
  if (res.deletedCount === 0) throw new AppError('Role not found', 404);
  invalidateRoles();
};

// ---------------------------------------------------------------------------
// Users & staff
// ---------------------------------------------------------------------------

const roleNames = async (): Promise<Map<string, string>> =>
  new Map((await listRoles()).map((r) => [r.key, r.name]));

const withRoleName = (u: IUser, names: Map<string, string>) => ({
  ...(u.toJSON() as Record<string, unknown>),
  id: u._id.toString(),
  role: u.role,
  roleName: names.get(u.role) ?? u.role,
});

export const listUsers = async (q: {
  role?: string;
  type?: 'staff' | 'customer';
  search?: string;
  page?: number;
  limit?: number;
}): Promise<Paginated<Record<string, unknown>>> => {
  const { page, pageSize, skip } = pageParams(q.page, q.limit);
  const filter: FilterQuery<IUser> = {};
  if (q.role) filter.role = q.role;
  else if (q.type === 'staff') filter.role = { $ne: CUSTOMER_ROLE };
  else if (q.type === 'customer') filter.role = CUSTOMER_ROLE;
  if (q.search) {
    const re = new RegExp(escapeRegex(q.search), 'i');
    filter.$or = [{ fullName: re }, { email: re }];
  }
  const [items, total, names] = await Promise.all([
    User.find(filter).sort({ createdAt: -1 }).skip(skip).limit(pageSize),
    User.countDocuments(filter),
    roleNames(),
  ]);
  return paginated(items.map((u) => withRoleName(u, names)), total, page, pageSize);
};

export const getUser = async (id: string) => {
  const user = await User.findById(id);
  if (!user) throw new AppError('User not found', 404);
  const permissions = await getRolePermissions(user.role);
  return { ...withRoleName(user, await roleNames()), permissions };
};

const assertRole = async (role: string): Promise<void> => {
  if (!(await roleExists(role))) throw new AppError(`Role "${role}" does not exist`, 400);
};

/** Creates a staff (or customer) account with a password set by the admin. */
export const createUser = async (input: {
  fullName: string;
  email: string;
  password: string;
  role: string;
}) => {
  await assertRole(input.role);
  if (await User.exists({ email: input.email })) {
    throw new AppError('An account with this email already exists. Change its role instead.', 409);
  }
  const user = await User.create({
    fullName: input.fullName,
    email: input.email,
    password: await hashPassword(input.password),
    role: input.role,
    isEmailVerified: true,
  });
  return getUser(user._id.toString());
};

/**
 * Changes a user's name and/or role. Role changes apply on the user's next
 * request (permissions are read from the database every time).
 */
export const updateUser = async (
  id: string,
  input: { fullName?: string; role?: string },
  actorId: string
) => {
  const user = await User.findById(id);
  if (!user) throw new AppError('User not found', 404);

  if (input.role !== undefined && input.role !== user.role) {
    if (id === actorId) throw new AppError('You cannot change your own role', 400);
    await assertRole(input.role);
    if (user.role === ADMIN_ROLE) {
      const admins = await User.countDocuments({ role: ADMIN_ROLE });
      if (admins <= 1) throw new AppError('The last admin cannot be removed', 400);
    }
    user.role = input.role;
  }
  if (input.fullName !== undefined) user.fullName = input.fullName;
  await user.save();
  return getUser(id);
};
