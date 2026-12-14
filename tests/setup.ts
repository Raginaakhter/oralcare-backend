import os from 'os';
import path from 'path';
import { config as loadEnv } from 'dotenv';

// Must happen BEFORE importing any app module that reads env.
loadEnv();

process.env.NODE_ENV = 'test';

// Test uploads go to a throwaway folder, never the real uploads/ directory.
process.env.UPLOAD_DIR = path.join(os.tmpdir(), 'oralcare-test-uploads');

// Uploads in tests stay on local disk, never the real Cloudinary account
// (tests/cloudinary.test.ts sets its own fake keys and mocks fetch).
// Empty (not deleted) so a later dotenv.config() in src/config/env.ts can't refill them.
for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET']) {
  process.env[k] = '';
}

const testUri = process.env.MONGODB_URI_TEST;
if (!testUri) {
  throw new Error('MONGODB_URI_TEST is required to run tests.');
}
process.env.MONGODB_URI = testUri;

// Fail fast if JWT secrets are missing in CI.
if (!process.env.ACCESS_TOKEN_SECRET || !process.env.REFRESH_TOKEN_SECRET) {
  throw new Error(
    'ACCESS_TOKEN_SECRET and REFRESH_TOKEN_SECRET must be set for tests.'
  );
}
