import { Router } from 'express';
import {
  register,
  login,
  refresh,
  logout,
  logoutAll,
  me,
  verifyEmail,
  resendVerificationEmail,
  forgotPassword,
  verifyResetOtp,
  resetPassword,
  updateMe,
  changeMyPassword,
  mySessions,
  revokeMySession,
} from '../controllers/auth.controller';
import { validateBody } from '../middlewares/validate';
import { requireAuth } from '../middlewares/auth';
import {
  loginLimiter,
  registerLimiter,
  refreshLimiter,
  emailVerificationLimiter,
  forgotPasswordLimiter,
  resetOtpLimiter,
} from '../middlewares/rateLimit';
import {
  registerSchema,
  loginSchema,
  verifyEmailSchema,
  resendVerificationSchema,
  forgotPasswordSchema,
  verifyResetOtpSchema,
  resetPasswordSchema,
  updateProfileSchema,
  changePasswordSchema,
} from '../schemas/auth.schemas';

const router = Router();

router.post('/register', registerLimiter, validateBody(registerSchema), register);
router.post('/login', loginLimiter, validateBody(loginSchema), login);
router.post('/refresh', refreshLimiter, refresh);
router.post('/logout', logout);
router.post('/logout-all', requireAuth, logoutAll);
router.get('/me', requireAuth, me);
router.patch('/me', requireAuth, validateBody(updateProfileSchema), updateMe);
router.post('/change-password', requireAuth, resetOtpLimiter, validateBody(changePasswordSchema), changeMyPassword);
router.get('/sessions', requireAuth, mySessions);
router.delete('/sessions/:id', requireAuth, revokeMySession);
router.post(
  '/verify-email',
  emailVerificationLimiter,
  validateBody(verifyEmailSchema),
  verifyEmail
);
router.post(
  '/resend-verification',
  emailVerificationLimiter,
  validateBody(resendVerificationSchema),
  resendVerificationEmail
);

// Password reset via 6-digit email code
router.post('/forgot-password', forgotPasswordLimiter, validateBody(forgotPasswordSchema), forgotPassword);
router.post('/verify-reset-otp', resetOtpLimiter, validateBody(verifyResetOtpSchema), verifyResetOtp);
router.post('/reset-password', resetOtpLimiter, validateBody(resetPasswordSchema), resetPassword);

export default router;
