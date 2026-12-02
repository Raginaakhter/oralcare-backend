import { Request, Response, NextFunction } from 'express';
import type { Permission } from '../config/permissions.config';
import { AppError } from '../utils/AppError';

export type { Permission };

/** True when the signed-in user's role grants `perm`. */
export const can = (req: Request, perm: Permission): boolean =>
  !!req.user?.permissions.includes(perm);

/** Must run after requireAuth. Requires at least one of the listed permissions. */
export const requireAnyPermission =
  (...perms: Permission[]) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(new AppError('Authentication required', 401));
    if (!perms.some((p) => can(req, p))) {
      return next(new AppError('Forbidden: insufficient privileges', 403));
    }
    next();
  };

/** Must run after requireAuth. Requires every listed permission. */
export const requirePermission =
  (...perms: Permission[]) =>
  (req: Request, _res: Response, next: NextFunction): void => {
    if (!req.user) return next(new AppError('Authentication required', 401));
    if (!perms.every((p) => can(req, p))) {
      return next(new AppError('Forbidden: insufficient privileges', 403));
    }
    next();
  };
