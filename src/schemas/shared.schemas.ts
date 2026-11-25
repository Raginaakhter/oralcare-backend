import { z } from 'zod';

/**
 * Image reference: an absolute http(s) URL, or a site path such as
 * /uploads/product/x.jpg (what the upload endpoints return) or /images/p01.png.
 */
export const imageRef = z
  .string()
  .trim()
  .max(2048)
  .refine((s) => /^https?:\/\/\S+$/i.test(s) || /^\/[^\s/][^\s]*$/.test(s), {
    message: 'Must be an http(s) URL or a path starting with /',
  });
