import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';

import app from '../src/app';
import { connectDB, disconnectDB } from '../src/config/db';
import { User } from '../src/models/user.model';
import { Session } from '../src/models/session.model';
import { VerificationToken } from '../src/models/verificationToken.model';
import { sentPasswordResetEmails, _resetMailboxForTests } from '../src/services/mailer.service';
import { TEST_USER, registerUser } from './helpers';

const api = '/api/v1/auth';

beforeAll(async () => {
  await connectDB();
});

afterAll(async () => {
  await disconnectDB();
});

beforeEach(async () => {
  await Promise.all([User.deleteMany({}), Session.deleteMany({}), VerificationToken.deleteMany({})]);
  _resetMailboxForTests();
});

const requestCode = async (): Promise<string> => {
  const res = await request(app).post(`${api}/forgot-password`).send({ email: TEST_USER.email });
  expect(res.status).toBe(200);
  const mail = sentPasswordResetEmails.at(-1);
  expect(mail?.to).toBe(TEST_USER.email);
  expect(mail?.otp).toMatch(/^\d{6}$/);
  return mail!.otp;
};

describe('Password reset with email OTP', () => {
  it('emails a 6-digit code and resets the password', async () => {
    await registerUser(app);
    const otp = await requestCode();

    const check = await request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp });
    expect(check.status).toBe(200);

    const reset = await request(app)
      .post(`${api}/reset-password`)
      .send({ email: TEST_USER.email, otp, password: 'BrandNew456' });
    expect(reset.status).toBe(200);

    const oldLogin = await request(app).post(`${api}/login`).send({ email: TEST_USER.email, password: TEST_USER.password });
    expect(oldLogin.status).toBe(401);
    const newLogin = await request(app).post(`${api}/login`).send({ email: TEST_USER.email, password: 'BrandNew456' });
    expect(newLogin.status).toBe(200);
    expect(newLogin.body.data.user.isEmailVerified).toBe(true);
  });

  it('does not reveal whether an email is registered', async () => {
    const res = await request(app).post(`${api}/forgot-password`).send({ email: 'nobody@example.com' });
    expect(res.status).toBe(200);
    expect(sentPasswordResetEmails).toHaveLength(0);
  });

  it('cannot reuse a code once the password is reset', async () => {
    await registerUser(app);
    const otp = await requestCode();
    await request(app).post(`${api}/reset-password`).send({ email: TEST_USER.email, otp, password: 'BrandNew456' });
    const again = await request(app)
      .post(`${api}/reset-password`)
      .send({ email: TEST_USER.email, otp, password: 'Another789X' });
    expect(again.status).toBe(400);
  });

  it('locks the code after 5 wrong attempts', async () => {
    await registerUser(app);
    const otp = await requestCode();
    const wrong = otp === '000000' ? '111111' : '000000';
    for (let i = 0; i < 4; i++) {
      const r = await request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp: wrong });
      expect(r.status).toBe(400);
    }
    const fifth = await request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp: wrong });
    expect(fifth.status).toBe(429);
    const right = await request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp });
    expect(right.status).toBe(400);
  });

  it('cannot bypass the attempt limit with parallel guesses', async () => {
    await registerUser(app);
    const otp = await requestCode();
    const wrong = otp === '000000' ? '111111' : '000000';
    const results = await Promise.all(
      Array.from({ length: 30 }, () =>
        request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp: wrong })
      )
    );
    // Only 5 guesses may ever be checked; every other request is refused without a check.
    const checkedWrong = results.filter((r) => /^Incorrect code/.test(r.body.message));
    expect(checkedWrong).toHaveLength(4);
    expect(results.some((r) => r.status === 200)).toBe(false);
    expect(results.every((r) => r.status === 400 || r.status === 429)).toBe(true);
    const record = await VerificationToken.findOne({ purpose: 'password-reset' });
    expect(record!.attempts).toBe(5);
    const right = await request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp });
    expect(right.status).not.toBe(200);
  });

  it('lets a code reset the password only once, even in parallel', async () => {
    await registerUser(app);
    const otp = await requestCode();
    const results = await Promise.all(
      ['BrandNew456', 'Another789X', 'Third1234Y'].map((password) =>
        request(app).post(`${api}/reset-password`).send({ email: TEST_USER.email, otp, password })
      )
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
  });

  it('rejects an expired code', async () => {
    await registerUser(app);
    const otp = await requestCode();
    await VerificationToken.updateMany({ purpose: 'password-reset' }, { $set: { expiresAt: new Date(Date.now() - 1000) } });
    const r = await request(app).post(`${api}/verify-reset-otp`).send({ email: TEST_USER.email, otp });
    expect(r.status).toBe(400);
  });

  it('signs the user out of every device after a reset', async () => {
    await registerUser(app);
    await request(app).post(`${api}/login`).send({ email: TEST_USER.email, password: TEST_USER.password });
    const otp = await requestCode();
    await request(app).post(`${api}/reset-password`).send({ email: TEST_USER.email, otp, password: 'BrandNew456' });
    expect(await Session.countDocuments({ revokedAt: null })).toBe(0);
  });

  it('applies the normal password rules', async () => {
    await registerUser(app);
    const otp = await requestCode();
    const r = await request(app).post(`${api}/reset-password`).send({ email: TEST_USER.email, otp, password: 'weak' });
    expect(r.status).toBe(400);
  });

  it('does not send a second code within the cooldown', async () => {
    await registerUser(app);
    await requestCode();
    await request(app).post(`${api}/forgot-password`).send({ email: TEST_USER.email });
    expect(sentPasswordResetEmails).toHaveLength(1);
  });
});
