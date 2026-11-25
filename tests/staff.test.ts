import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { Role } from '../src/models/role.model';
import { initOrderModels, clearOrderModels, seedUser, TestUser } from './orderHelpers';

const api = '/api/v1';

let admin: TestUser;
let customer: TestUser;

beforeAll(async () => {
  await connectDB();
  await initOrderModels();
  await Role.init();
});
afterAll(async () => {
  await disconnectDB();
});
beforeEach(async () => {
  await clearOrderModels();
  await Role.deleteMany({});
  admin = await seedUser('admin');
  customer = await seedUser('user');
});

const createStaff = async (role: string, email = `${role}.${Date.now()}@example.com`) => {
  const res = await request(app)
    .post(`${api}/admin/users`)
    .set(admin.auth)
    .send({ fullName: `Staff ${role}`, email, password: 'Staff1234', role });
  expect(res.status).toBe(201);
  const login = await request(app).post(`${api}/auth/login`).send({ email, password: 'Staff1234' });
  expect(login.status).toBe(200);
  return {
    id: res.body.data.id as string,
    login: login.body.data,
    auth: { Authorization: `Bearer ${login.body.data.accessToken}` },
  };
};

describe('permissions & roles', () => {
  it('lists permissions and built-in roles', async () => {
    const perms = await request(app).get(`${api}/admin/permissions`).set(admin.auth);
    expect(perms.status).toBe(200);
    const staffPerm = perms.body.data.find((p: { key: string }) => p.key === 'staff:manage');
    expect(staffPerm.assignable).toBe(false);

    const roles = await request(app).get(`${api}/admin/roles`).set(admin.auth);
    expect(roles.status).toBe(200);
    const keys = roles.body.data.map((r: { key: string }) => r.key);
    expect(keys).toEqual(expect.arrayContaining(['admin', 'manager', 'sales', 'user']));
    expect(roles.body.data.find((r: { key: string }) => r.key === 'admin').userCount).toBe(1);
  });

  it('only staff:manage holders can manage roles', async () => {
    const manager = await seedUser('manager');
    for (const who of [customer, manager]) {
      expect((await request(app).get(`${api}/admin/roles`).set(who.auth)).status).toBe(403);
    }
    expect((await request(app).get(`${api}/admin/roles`)).status).toBe(401);
  });

  it('creates, updates and deletes a custom role', async () => {
    const created = await request(app)
      .post(`${api}/admin/roles`)
      .set(admin.auth)
      .send({ name: 'Content Editor', permissions: ['dashboard:access', 'content:manage'] });
    expect(created.status).toBe(201);
    expect(created.body.data.key).toBe('content-editor');

    const dup = await request(app).post(`${api}/admin/roles`).set(admin.auth).send({ name: 'Content Editor' });
    expect(dup.status).toBe(409);

    const updated = await request(app)
      .patch(`${api}/admin/roles/content-editor`)
      .set(admin.auth)
      .send({ permissions: ['dashboard:access', 'content:manage', 'reviews:manage'] });
    expect(updated.status).toBe(200);
    expect(updated.body.data.permissions).toContain('reviews:manage');

    const del = await request(app).delete(`${api}/admin/roles/content-editor`).set(admin.auth);
    expect(del.status).toBe(200);
    expect((await request(app).get(`${api}/admin/roles/content-editor`).set(admin.auth)).status).toBe(404);
  });

  it('rejects unknown or admin-only permissions on custom roles', async () => {
    for (const permissions of [['staff:manage'], ['not:real']]) {
      const res = await request(app).post(`${api}/admin/roles`).set(admin.auth).send({ name: 'Bad Role', permissions });
      expect(res.status).toBe(400);
    }
  });

  it('protects system and built-in roles', async () => {
    expect((await request(app).patch(`${api}/admin/roles/admin`).set(admin.auth).send({ name: 'Boss' })).status).toBe(400);
    expect((await request(app).patch(`${api}/admin/roles/user`).set(admin.auth).send({ name: 'Buyer' })).status).toBe(400);
    expect((await request(app).delete(`${api}/admin/roles/sales`).set(admin.auth)).status).toBe(400);
  });

  it('will not delete a role that is still assigned', async () => {
    await request(app).post(`${api}/admin/roles`).set(admin.auth).send({ name: 'Packer', permissions: ['orders:read'] });
    await createStaff('packer');
    expect((await request(app).delete(`${api}/admin/roles/packer`).set(admin.auth)).status).toBe(409);
  });
});

describe('staff accounts', () => {
  it('login and /auth/me return the role permissions', async () => {
    const sales = await createStaff('sales');
    expect(sales.login.user.role).toBe('sales');
    expect(sales.login.user.permissions).toEqual(expect.arrayContaining(['dashboard:access', 'orders:read']));

    const me = await request(app).get(`${api}/auth/me`).set(sales.auth);
    expect(me.status).toBe(200);
    expect(me.body.data.permissions).toContain('dashboard:access');
    expect(me.body.data.password).toBeUndefined();

    const meCustomer = await request(app).get(`${api}/auth/me`).set(customer.auth);
    expect(meCustomer.body.data.permissions).toEqual([]);
  });

  it('sales can work orders and read customers but not coupons, content or staff', async () => {
    const sales = await createStaff('sales');
    expect((await request(app).get(`${api}/admin/orders`).set(sales.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/admin/customers`).set(sales.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/admin/coupons`).set(sales.auth)).status).toBe(403);
    expect((await request(app).get(`${api}/admin/deals`).set(sales.auth)).status).toBe(403);
    expect((await request(app).get(`${api}/admin/users`).set(sales.auth)).status).toBe(403);
  });

  it('a role change applies on the next request', async () => {
    const staff = await createStaff('sales');
    expect((await request(app).get(`${api}/admin/coupons`).set(staff.auth)).status).toBe(403);

    const res = await request(app).patch(`${api}/admin/users/${staff.id}`).set(admin.auth).send({ role: 'admin' });
    expect(res.status).toBe(200);
    expect(res.body.data.roleName).toBe('Admin');
    expect((await request(app).get(`${api}/admin/coupons`).set(staff.auth)).status).toBe(200);

    await request(app).patch(`${api}/admin/users/${staff.id}`).set(admin.auth).send({ role: 'user' });
    expect((await request(app).get(`${api}/admin/orders`).set(staff.auth)).status).toBe(403);
  });

  it('editing a role changes what its users can do', async () => {
    const sales = await createStaff('sales');
    expect((await request(app).get(`${api}/admin/coupons`).set(sales.auth)).status).toBe(403);
    const edit = await request(app)
      .patch(`${api}/admin/roles/sales`)
      .set(admin.auth)
      .send({ permissions: ['dashboard:access', 'orders:read', 'orders:manage', 'customers:read', 'coupons:manage'] });
    expect(edit.status).toBe(200);
    expect((await request(app).get(`${api}/admin/coupons`).set(sales.auth)).status).toBe(200);
  });

  it('validates new accounts', async () => {
    const weak = await request(app)
      .post(`${api}/admin/users`)
      .set(admin.auth)
      .send({ fullName: 'Weak', email: 'weak@example.com', password: '12345678', role: 'sales' });
    expect(weak.status).toBe(400);

    const badRole = await request(app)
      .post(`${api}/admin/users`)
      .set(admin.auth)
      .send({ fullName: 'Nobody', email: 'nobody@example.com', password: 'Staff1234', role: 'ghost' });
    expect(badRole.status).toBe(400);

    await createStaff('manager', 'dup@example.com');
    const dup = await request(app)
      .post(`${api}/admin/users`)
      .set(admin.auth)
      .send({ fullName: 'Dup', email: 'dup@example.com', password: 'Staff1234', role: 'sales' });
    expect(dup.status).toBe(409);
  });

  it('admins cannot change their own role or remove the last admin', async () => {
    const self = await request(app).patch(`${api}/admin/users/${admin.id}`).set(admin.auth).send({ role: 'user' });
    expect(self.status).toBe(400);

    const second = await createStaff('admin');
    const demote = await request(app).patch(`${api}/admin/users/${admin.id}`).set(second.auth).send({ role: 'manager' });
    expect(demote.status).toBe(200);
    const last = await request(app).patch(`${api}/admin/users/${second.id}`).set(admin.auth).send({ role: 'user' });
    expect(last.status).toBe(403); // no longer an admin
  });

  it('lists staff and customers separately', async () => {
    await createStaff('sales');
    const staff = await request(app).get(`${api}/admin/users?type=staff`).set(admin.auth);
    expect(staff.status).toBe(200);
    expect(staff.body.data.items.every((u: { role: string }) => u.role !== 'user')).toBe(true);

    const customers = await request(app).get(`${api}/admin/customers`).set(admin.auth);
    expect(customers.body.data.items.every((u: { role: string }) => u.role === 'user')).toBe(true);

    expect((await request(app).get(`${api}/admin/customers/${customer.id}`).set(admin.auth)).status).toBe(200);
    expect((await request(app).get(`${api}/admin/customers/${admin.id}`).set(admin.auth)).status).toBe(404);
    expect((await request(app).get(`${api}/admin/users?type=bogus`).set(admin.auth)).status).toBe(400);
  });
});
