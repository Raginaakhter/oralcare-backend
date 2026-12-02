/**
 * Every permission the admin dashboard understands. Roles are sets of these;
 * an admin can create roles (e.g. "Sales") and pick any of them, except the
 * admin-only ones, so nobody can grant themselves control over staff.
 */
export const PERMISSION_DEFS = [
  { key: 'dashboard:access', group: 'General', label: 'Open the admin dashboard' },
  { key: 'catalog:manage', group: 'Catalog', label: 'Manage products, categories, brands and stock' },
  { key: 'orders:read', group: 'Sales', label: 'View orders and order analytics' },
  { key: 'orders:manage', group: 'Sales', label: 'Confirm, update, ship and cancel orders' },
  { key: 'orders:delete', group: 'Sales', label: 'Delete cancelled or failed orders for good' },
  { key: 'returns:manage', group: 'Sales', label: 'Handle return requests' },
  { key: 'payments:read', group: 'Sales', label: 'View payment details and transactions' },
  { key: 'refunds:manage', group: 'Sales', label: 'Issue and complete refunds' },
  { key: 'customers:read', group: 'Sales', label: 'View customer accounts' },
  { key: 'support:manage', group: 'Sales', label: 'Read and answer contact messages' },
  { key: 'coupons:manage', group: 'Marketing', label: 'Create and edit coupons' },
  { key: 'promotions:manage', group: 'Marketing', label: 'Offers, combos, flash sales and broadcasts' },
  { key: 'content:manage', group: 'Content', label: 'Banners, footer, blog, deals, looks, testimonials, Instagram, newsletter, pages, FAQ' },
  { key: 'reviews:manage', group: 'Content', label: 'Moderate product reviews' },
  { key: 'expenses:manage', group: 'Finance', label: 'Record and edit business expenses' },
  { key: 'reports:read', group: 'Finance', label: 'View profit & loss and business reports' },
  { key: 'settings:manage', group: 'Administration', label: 'Store settings, delivery charges and notification emails' },
  { key: 'activity:read', group: 'Administration', label: 'View the staff activity log' },
  { key: 'staff:manage', group: 'Administration', label: 'Manage staff accounts and roles (admins only)' },
] as const;

export type Permission = (typeof PERMISSION_DEFS)[number]['key'];

export const ALL_PERMISSIONS: Permission[] = PERMISSION_DEFS.map((p) => p.key);

/** Never assignable to custom roles: only the built-in admin role has them. */
export const ADMIN_ONLY_PERMISSIONS: readonly Permission[] = ['staff:manage'];

export const ASSIGNABLE_PERMISSIONS: Permission[] = ALL_PERMISSIONS.filter(
  (p) => !ADMIN_ONLY_PERMISSIONS.includes(p)
);

export const ADMIN_ROLE = 'admin';
export const CUSTOMER_ROLE = 'user';

export interface RoleDefaults {
  name: string;
  description: string;
  permissions: Permission[];
  /** Locked: cannot be edited or deleted. */
  isSystem: boolean;
}

/**
 * Built-in roles. "manager" and "sales" are starting points the admin can edit
 * (their changes are stored in the roles collection and take precedence).
 */
export const BUILT_IN_ROLES: Record<string, RoleDefaults> = {
  admin: {
    name: 'Admin',
    description: 'Full access to everything, including staff and roles.',
    permissions: ALL_PERMISSIONS,
    isSystem: true,
  },
  manager: {
    name: 'Manager',
    description: 'Runs day-to-day orders, returns and reviews.',
    permissions: [
      'dashboard:access',
      'orders:read',
      'orders:manage',
      'returns:manage',
      'payments:read',
      'customers:read',
      'reviews:manage',
      'support:manage',
    ],
    isSystem: false,
  },
  sales: {
    name: 'Sales',
    description: 'Handles orders and customers.',
    permissions: ['dashboard:access', 'orders:read', 'orders:manage', 'customers:read'],
    isSystem: false,
  },
  user: {
    name: 'Customer',
    description: 'Shop customers. No dashboard access.',
    permissions: [],
    isSystem: true,
  },
};
