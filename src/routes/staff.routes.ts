import { Router } from 'express';
import { requireAuth } from '../middlewares/auth';
import { requirePermission } from '../middlewares/permissions';
import { validateBody } from '../middlewares/validate';
import * as c from '../controllers/staff.controller';
import {
  createRoleSchema,
  updateRoleSchema,
  createUserSchema,
  updateUserSchema,
} from '../schemas/staff.schemas';

const staffAdmin = [requireAuth, requirePermission('staff:manage')] as const;

/** /admin/permissions */
export const adminPermissionRouter = Router();
adminPermissionRouter.get('/', ...staffAdmin, c.listPermissions);

/** /admin/roles */
export const adminRoleRouter = Router();
adminRoleRouter.use(...staffAdmin);
adminRoleRouter.get('/', c.listRoles);
adminRoleRouter.post('/', validateBody(createRoleSchema), c.createRole);
adminRoleRouter.get('/:key', c.getRole);
adminRoleRouter.patch('/:key', validateBody(updateRoleSchema), c.updateRole);
adminRoleRouter.delete('/:key', c.deleteRole);

/** /admin/users */
export const adminUserRouter = Router();
adminUserRouter.use(...staffAdmin);
adminUserRouter.get('/', c.listUsers);
adminUserRouter.post('/', validateBody(createUserSchema), c.createUser);
adminUserRouter.get('/:id', c.getUser);
adminUserRouter.patch('/:id', validateBody(updateUserSchema), c.updateUser);

/** /admin/customers */
export const adminCustomerRouter = Router();
adminCustomerRouter.use(requireAuth, requirePermission('customers:read'));
adminCustomerRouter.get('/', c.listCustomers);
adminCustomerRouter.get('/:id', c.getCustomer);
