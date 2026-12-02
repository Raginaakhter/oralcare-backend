import { Request, Response } from 'express';
import { User } from '../models/user.model';
import { getRolePermissions } from '../services/role.service';
import { asyncHandler } from '../utils/asyncHandler';
import { AppError } from '../utils/AppError';
import { isProd, isTest } from '../config/env';
import {
  REFRESH_COOKIE_NAME,
  refreshCookieOptions,
  clearRefreshCookieOptions,
} from '../utils/cookie';
import {
  registerUser,
  loginUser,
  rotateRefreshToken,
  revokeSession,
  revokeAllSessionsForUser,
  verifyEmailWithToken,
  resendVerification,
  requestPasswordReset,
  verifyPasswordResetOtp,
  resetPasswordWithOtp,
  updateProfile,
  changePassword,
  listSessions,
  revokeOwnSession,
  sessionIdForRefreshToken,
  TokenPair,
} from '../services/auth.service';
import { recordActivity } from '../services/activityLog.service';
import { CUSTOMER_ROLE } from '../config/permissions.config';
import { ENV } from '../config/env';

const buildDeviceContext = (req: Request) => ({
  deviceInfo: req.get('user-agent')?.slice(0, 500),
  ipAddress: req.ip,
});

const sendRefreshCookie = (res: Response, pair: TokenPair): void => {
  res.cookie(REFRESH_COOKIE_NAME, pair.refreshToken, refreshCookieOptions());
};

const includeTestToken = (body: Record<string, unknown>, token?: string) => {
  if (!isProd && token) body._devVerificationToken = token;
  return body;
};

export const register = asyncHandler(async (req: Request, res: Response) => {
  const { fullName, email, password } = req.body;
  const { userId, verificationToken } = await registerUser({
    fullName,
    email,
    password,
  });

  res.status(201).json(
    includeTestToken(
      {
        success: true,
        message: 'Registration successful. Check your email to verify your account.',
        data: { userId, email },
      },
      verificationToken
    )
  );
});

export const login = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = req.body;
  const { user, tokens } = await loginUser({ email, password }, buildDeviceContext(req));

  sendRefreshCookie(res, tokens);

  if (user.role !== CUSTOMER_ROLE) {
    void recordActivity({
      actorId: user._id.toString(),
      action: 'Signed in',
      area: 'auth',
      method: 'POST',
      path: '/auth/login',
      target: user.email,
      ip: req.ip,
      userAgent: req.get('user-agent'),
    });
  }

  res.json({
    success: true,
    data: {
      user: {
        id: user._id.toString(),
        fullName: user.fullName,
        email: user.email,
        role: user.role,
        permissions: await getRolePermissions(user.role),
        isEmailVerified: user.isEmailVerified,
      },
      accessToken: tokens.accessToken,
      accessTokenExpiresIn: '15m',
    },
  });
});

export const refresh = asyncHandler(async (req: Request, res: Response) => {
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[
    REFRESH_COOKIE_NAME
  ];
  const bodyToken =
    typeof req.body === 'object' && req.body
      ? (req.body as Record<string, unknown>).refreshToken
      : undefined;
  const token = cookieToken || (typeof bodyToken === 'string' ? bodyToken : undefined);

  if (!token) throw new AppError('Refresh token missing', 401);

  try {
    const tokens = await rotateRefreshToken(token, buildDeviceContext(req));
    sendRefreshCookie(res, tokens);
    res.json({
      success: true,
      data: {
        accessToken: tokens.accessToken,
        accessTokenExpiresIn: '15m',
      },
    });
  } catch (err) {
    res.clearCookie(REFRESH_COOKIE_NAME, clearRefreshCookieOptions());
    throw err;
  }
});

export const logout = asyncHandler(async (req: Request, res: Response) => {
  const cookieToken = (req.cookies as Record<string, string> | undefined)?.[
    REFRESH_COOKIE_NAME
  ];
  if (cookieToken) await revokeSession(cookieToken);
  res.clearCookie(REFRESH_COOKIE_NAME, clearRefreshCookieOptions());
  res.json({ success: true, message: 'Logged out' });
});

export const logoutAll = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw new AppError('Authentication required', 401);
  await revokeAllSessionsForUser(req.user.id);
  res.clearCookie(REFRESH_COOKIE_NAME, clearRefreshCookieOptions());
  res.json({ success: true, message: 'Logged out from all devices' });
});

export const me = asyncHandler(async (req: Request, res: Response) => {
  if (!req.user) throw new AppError('Authentication required', 401);
  const user = await User.findById(req.user.id);
  if (!user) throw new AppError('User no longer exists', 404);
  res.json({ success: true, data: { ...user.toJSON(), permissions: req.user.permissions } });
});

// ---- My profile ----

const currentRefreshToken = (req: Request): string | undefined =>
  (req.cookies as Record<string, string> | undefined)?.[REFRESH_COOKIE_NAME];

export const updateMe = asyncHandler(async (req: Request, res: Response) => {
  const { user, emailChanged, verificationToken } = await updateProfile(req.user!.id, req.body);
  res.json(
    includeTestToken(
      {
        success: true,
        message: emailChanged ? 'Profile updated. Check your new email to verify it.' : 'Profile updated',
        data: { ...user.toJSON(), permissions: req.user!.permissions },
      },
      emailChanged ? verificationToken : undefined
    )
  );
});

export const changeMyPassword = asyncHandler(async (req: Request, res: Response) => {
  const currentSession = await sessionIdForRefreshToken(currentRefreshToken(req));
  const { signedOutSessions } = await changePassword(req.user!.id, req.body, currentSession);
  res.json({
    success: true,
    message: signedOutSessions
      ? `Password changed. Signed out of ${signedOutSessions} other device(s).`
      : 'Password changed',
    data: { signedOutSessions },
  });
});

export const mySessions = asyncHandler(async (req: Request, res: Response) => {
  const currentSession = await sessionIdForRefreshToken(currentRefreshToken(req));
  res.json({ success: true, data: await listSessions(req.user!.id, currentSession) });
});

export const revokeMySession = asyncHandler(async (req: Request, res: Response) => {
  const id = req.params.id;
  if (!id || !/^[a-f\d]{24}$/i.test(id)) throw new AppError('Invalid session id', 400);
  const currentSession = await sessionIdForRefreshToken(currentRefreshToken(req));
  await revokeOwnSession(req.user!.id, id);
  if (id === currentSession) res.clearCookie(REFRESH_COOKIE_NAME, clearRefreshCookieOptions());
  res.json({ success: true, message: 'Session signed out', data: { current: id === currentSession } });
});

export const verifyEmail = asyncHandler(async (req: Request, res: Response) => {
  const { token } = req.body;
  await verifyEmailWithToken(token);
  res.json({ success: true, message: 'Email verified successfully' });
});

export const resendVerificationEmail = asyncHandler(
  async (req: Request, res: Response) => {
    const { email } = req.body;
    const result = await resendVerification(email);
    const body: Record<string, unknown> = {
      success: true,
      message:
        'If an account exists and is unverified, a new verification email has been sent.',
    };
    if (!isProd && isTest && result.verificationToken) {
      body._devVerificationToken = result.verificationToken;
    } else if (!isProd && result.verificationToken) {
      body._devVerificationToken = result.verificationToken;
    }
    res.json(body);
  }
);

// ---- Password reset ----

export const forgotPassword = asyncHandler(async (req: Request, res: Response) => {
  const { otp } = await requestPasswordReset(req.body.email);
  const body: Record<string, unknown> = {
    success: true,
    message: `If an account exists for that email, a 6-digit code has been sent. It expires in ${ENV.PASSWORD_RESET_OTP_TTL_MIN} minutes.`,
  };
  // Without a real mail provider in development, hand the code back so the flow can be tested.
  if (!isProd && !ENV.RESEND_API_KEY && otp) body._devOtp = otp;
  res.json(body);
});

export const verifyResetOtp = asyncHandler(async (req: Request, res: Response) => {
  await verifyPasswordResetOtp(req.body.email, req.body.otp);
  res.json({ success: true, message: 'Code verified' });
});

export const resetPassword = asyncHandler(async (req: Request, res: Response) => {
  const { email, otp, password } = req.body;
  await resetPasswordWithOtp(email, otp, password);
  res.clearCookie(REFRESH_COOKIE_NAME, clearRefreshCookieOptions());
  res.json({ success: true, message: 'Password updated. Please sign in with your new password.' });
});
