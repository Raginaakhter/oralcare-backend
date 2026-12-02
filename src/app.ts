import express, { Application } from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import cookieParser from 'cookie-parser';
import routes from './routes';
import { notFound } from './middlewares/notFound';
import { errorHandler } from './middlewares/errorHandler';
import { activityLogger } from './middlewares/activityLogger';
import { ENV, isProd, isTest } from './config/env';
import { uploadRoot } from './middlewares/upload';
import { AppError } from './utils/AppError';

const app: Application = express();

const allowedOrigins = new Set(
  [ENV.CLIENT_URL, ...ENV.CORS_ORIGINS, 'http://localhost:3000']
    .filter(Boolean)
    .map((o) => o.replace(/\/+$/, ''))
);

// In development, also accept the frontend opened via 127.0.0.1 or a LAN IP (e.g. a phone).
const DEV_LOCAL_ORIGIN =
  /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\]|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)(:\d+)?$/;

const isAllowedOrigin = (origin: string): boolean =>
  allowedOrigins.has(origin) || (!isProd && DEV_LOCAL_ORIGIN.test(origin));

app.disable('x-powered-by');
app.set('trust proxy', 1);
app.use(helmet());
app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || isAllowedOrigin(origin)) {
        callback(null, true);
        return;
      }
      callback(
        new AppError(
          `CORS: origin not allowed: ${origin}. Add it to CORS_ORIGINS in the backend .env.`,
          403
        )
      );
    },
    credentials: true,
  })
);
app.use(express.json({ limit: '100kb' }));
app.use(express.urlencoded({ extended: true, limit: '100kb' }));
app.use(cookieParser());
if (!isTest) app.use(morgan(isProd ? 'combined' : 'dev'));

// Serve uploaded images (banners, footer, etc.) read-only.
// helmet() sets Cross-Origin-Resource-Policy: same-origin, which makes browsers
// block these images on the storefront/admin (different origin/port) with
// ERR_BLOCKED_BY_RESPONSE.NotSameOrigin. Public media must be embeddable anywhere.
app.use(
  '/uploads',
  (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
    next();
  },
  express.static(uploadRoot, {
    fallthrough: true,
    maxAge: '7d',
    index: false,
  })
);

app.get('/', (_req, res) => {
  res.json({
    message: 'Welcome to OralCare API',
    docs: '/api/v1/health',
  });
});

app.use('/api/v1', activityLogger, routes);

app.use(notFound);
app.use(errorHandler);

export default app;
