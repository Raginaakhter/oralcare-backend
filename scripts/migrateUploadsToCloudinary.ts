/**
 * Copies every local upload (UPLOAD_DIR/<category>/<file>) to Cloudinary under the
 * same name: <CLOUDINARY_FOLDER>/uploads/<category>/<file name without extension>.
 *
 * The database is NOT changed: existing /uploads/... references (including the old
 * http://localhost:5000/uploads/... ones) are mapped to these Cloudinary copies by
 * the storefront's assetUrl() when NEXT_PUBLIC_CLOUDINARY_CLOUD_NAME is set.
 * Existing Cloudinary assets are never overwritten, so re-running is safe.
 *
 *   npm run migrate:uploads-to-cloudinary              # dry run: lists files
 *   npm run migrate:uploads-to-cloudinary -- --apply   # uploads them (re-run to resume)
 *   ... -- --apply --only=banner,product               # just these folders
 *
 * Needs CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET in the env.
 */
import fs from 'fs';
import path from 'path';
import { uploadRoot } from '../src/middlewares/upload';
import { ENV } from '../src/config/env';
import { cloudinaryConfigured, publicIdForUpload, uploadFileToCloudinary } from '../src/services/cloudinary.service';

const APPLY = process.argv.includes('--apply');
const MIME: Record<string, string> = {
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.svg': 'image/svg+xml',
};

async function main(): Promise<void> {
  if (!cloudinaryConfigured()) {
    console.error('Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET first.');
    process.exit(1);
  }
  // Storefront images first, so the site works as soon as possible on slow connections.
  const ORDER = ['banner', 'product', 'footer', 'content', 'return'];
  const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7).split(',').filter(Boolean);
  const cats = fs
    .readdirSync(uploadRoot, { withFileTypes: true })
    .filter((d) => d.isDirectory() && (!only || only.includes(d.name)))
    .map((d) => d.name)
    .sort((a, b) => (ORDER.indexOf(a) + 1 || 99) - (ORDER.indexOf(b) + 1 || 99));
  const files: string[] = [];
  for (const cat of cats) {
    for (const f of fs.readdirSync(path.join(uploadRoot, cat), { withFileTypes: true })) {
      if (!f.isFile() || !MIME[path.extname(f.name).toLowerCase()]) continue;
      // Tiny placeholder PNGs left by old test runs are not real images.
      if (fs.statSync(path.join(uploadRoot, cat, f.name)).size < 200) continue;
      files.push(`${cat}/${f.name}`);
    }
  }
  console.log(`${files.length} image(s) in ${uploadRoot} → cloud "${ENV.CLOUDINARY_CLOUD_NAME}", folder "${ENV.CLOUDINARY_FOLDER}/uploads"`);
  if (!APPLY) {
    for (const rel of files) console.log(`  ${rel} → ${publicIdForUpload(rel)}`);
    console.log('\nDry run. Re-run with --apply to upload.');
    return;
  }

  /** Public delivery URL; a 200 means it's already there (cheap check, no re-upload). */
  const deliveryUrl = (rel: string) =>
    `https://res.cloudinary.com/${ENV.CLOUDINARY_CLOUD_NAME}/image/upload/${publicIdForUpload(rel)}${path.extname(rel)}`;
  const alreadyThere = async (rel: string) => {
    try {
      return (await fetch(deliveryUrl(rel), { method: 'HEAD', signal: AbortSignal.timeout(20_000) })).ok;
    } catch {
      return false;
    }
  };

  let created = 0;
  let existed = 0;
  let failed = 0;
  for (const [i, rel] of files.entries()) {
    const n = `[${i + 1}/${files.length}]`;
    const kb = Math.round(fs.statSync(path.join(uploadRoot, rel)).size / 1024);
    if (await alreadyThere(rel)) {
      existed++;
      console.log(`${n} exists    ${rel}`);
      continue;
    }
    const t = Date.now();
    try {
      const r = await uploadFileToCloudinary(
        path.join(uploadRoot, rel),
        publicIdForUpload(rel),
        MIME[path.extname(rel).toLowerCase()],
        20 * 60_000 // slow uplinks: allow up to 20 min per file
      );
      if (r.created) created++;
      else existed++;
      console.log(`${n} ${r.created ? 'uploaded' : 'exists  '}  ${rel} (${kb} KB, ${Math.round((Date.now() - t) / 1000)}s)`);
    } catch (err) {
      failed++;
      console.error(`${n} FAILED    ${rel} (${kb} KB): ${(err as Error).message}`);
    }
  }
  console.log(`\nDone: ${created} uploaded, ${existed} already there, ${failed} failed.`);
  if (failed) process.exit(1);
}

main().catch((err) => {
  console.error('❌ Migration failed:', err);
  process.exit(1);
});
