import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { isTest } from '../config/env';

/** Requests for a reset code (each one sends an email). */
export const forgotPasswordLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many reset requests, try again later' },
  skip: () => isTest,
});

/** Code checks / password resets; each code also locks after 5 wrong tries. */
export const resetOtpLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many attempts, try again later' },
  skip: () => isTest,
});

const skipInTest = () => isTest;

/** Newsletter sign-ups (each new one sends a welcome email). */
export const newsletterLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests, try again later' },
  skip: skipInTest,
});

/** Storefront contact form (each message alerts staff by email). */
export const contactLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 5,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many messages, please try again later' },
  skip: skipInTest,
});

/** Customer pre-order bookings. Mount after requireAuth. */
export const preOrderLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? ''),
  message: { success: false, message: 'Too many pre-orders, try again later' },
  skip: skipInTest,
});

/** Writing / editing product reviews. Mount after requireAuth. */
export const reviewLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? ''),
  message: { success: false, message: 'Too many review submissions, try again later' },
  skip: skipInTest,
});

export const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 10,
  // Only failed attempts count, so signing in normally never locks anyone out.
  skipSuccessfulRequests: true,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many login attempts, try again later' },
  skip: skipInTest,
});

export const registerLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many registration attempts' },
  skip: skipInTest,
});

export const refreshLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many refresh attempts' },
  skip: skipInTest,
});

// Keyed per authenticated user (falls back to IP). Mount after requireAuth.
export const orderPlacementLimiter = rateLimit({
  windowMs: 10 * 60 * 1000,
  limit: 20,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  keyGenerator: (req) => req.user?.id ?? ipKeyGenerator(req.ip ?? ''),
  message: { success: false, message: 'Too many orders placed, try again later' },
  skip: skipInTest,
});

export const paymentCallbackLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many requests' },
  skip: skipInTest,
});

export const emailVerificationLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  message: { success: false, message: 'Too many verification requests' },
  skip: skipInTest,
});
