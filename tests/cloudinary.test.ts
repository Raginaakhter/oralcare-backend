import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import crypto from 'crypto';
import fs from 'fs';
import os from 'os';
import path from 'path';

// ENV is read when config/env loads, so set the keys before importing the service.
let svc: typeof import('../src/services/cloudinary.service');
beforeAll(async () => {
  process.env.CLOUDINARY_CLOUD_NAME = 'demo-cloud';
  process.env.CLOUDINARY_API_KEY = 'key123';
  process.env.CLOUDINARY_API_SECRET = 'secret456';
  process.env.CLOUDINARY_FOLDER = 'oralcarebd';
  vi.resetModules();
  svc = await import('../src/services/cloudinary.service');
});
afterAll(() => {
  vi.unstubAllGlobals();
  for (const k of ['CLOUDINARY_CLOUD_NAME', 'CLOUDINARY_API_KEY', 'CLOUDINARY_API_SECRET', 'CLOUDINARY_FOLDER']) {
    delete process.env[k];
  }
});

describe('Cloudinary storage', () => {
  it('maps local upload paths to public ids without the extension', () => {
    expect(svc.cloudinaryConfigured()).toBe(true);
    expect(svc.publicIdForUpload('banner/1796-abc.jpg')).toBe('oralcarebd/uploads/banner/1796-abc');
    expect(svc.publicIdForUpload('/uploads/product/ocb-1.png')).toBe('oralcarebd/uploads/product/ocb-1');
  });

  it('uploads with a valid signature and never overwrites', async () => {
    const file = path.join(os.tmpdir(), `cld-${Date.now()}.png`);
    fs.writeFileSync(file, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    let sent: FormData | undefined;
    let calledUrl = '';
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: FormData }) => {
        calledUrl = url;
        sent = init.body;
        return new Response(
          JSON.stringify({
            public_id: 'oralcarebd/uploads/banner/x',
            secure_url: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/oralcarebd/uploads/banner/x.png',
            bytes: 4,
          }),
          { status: 200 }
        );
      })
    );

    const r = await svc.uploadFileToCloudinary(file, 'oralcarebd/uploads/banner/x', 'image/png');
    fs.unlinkSync(file);

    expect(calledUrl).toBe('https://api.cloudinary.com/v1_1/demo-cloud/image/upload');
    expect(r).toEqual({
      publicId: 'oralcarebd/uploads/banner/x',
      secureUrl: 'https://res.cloudinary.com/demo-cloud/image/upload/v1/oralcarebd/uploads/banner/x.png',
      bytes: 4,
      created: true,
    });
    expect(sent!.get('overwrite')).toBe('false');
    expect(sent!.get('api_key')).toBe('key123');
    const ts = String(sent!.get('timestamp'));
    const expected = crypto
      .createHash('sha1')
      .update(`overwrite=false&public_id=oralcarebd/uploads/banner/x&timestamp=${ts}secret456`)
      .digest('hex');
    expect(sent!.get('signature')).toBe(expected);
  });

  it('redirects public /uploads files missing on disk to Cloudinary, never private ones', async () => {
    const { default: request } = await import('supertest');
    const { default: app } = await import('../src/app');

    const banner = await request(app).get('/uploads/banner/1796824875235-not-on-disk.jpg');
    expect(banner.status).toBe(302);
    expect(banner.headers.location).toBe(
      'https://res.cloudinary.com/demo-cloud/image/upload/oralcarebd/uploads/banner/1796824875235-not-on-disk.jpg'
    );
    const product = await request(app).get('/uploads/product/ocb-0-not-on-disk.png');
    expect(product.headers.location).toBe(
      'https://res.cloudinary.com/demo-cloud/image/upload/oralcarebd/uploads/product/ocb-0-not-on-disk.png'
    );

    // Return photos are private and other paths are not images we host.
    expect((await request(app).get('/uploads/return/1796-not-on-disk.jpg')).status).toBe(404);
    expect((await request(app).get('/uploads/banner/../.env')).status).toBe(404);
  });

  it('reports Cloudinary errors instead of storing a broken link', async () => {
    const file = path.join(os.tmpdir(), `cld-${Date.now()}-e.png`);
    fs.writeFileSync(file, 'x');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: { message: 'Invalid Signature' } }), { status: 401 })));
    await expect(svc.uploadFileToCloudinary(file, 'oralcarebd/uploads/banner/y')).rejects.toThrow(/Invalid Signature/);
    fs.unlinkSync(file);
  });
});
