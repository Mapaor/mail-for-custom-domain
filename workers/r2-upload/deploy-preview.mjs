import { spawnSync } from 'node:child_process';
import { unlinkSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.env.WORKERS_CI !== '1') {
  throw new Error('Preview Worker deployment is allowed only from Cloudflare Workers Builds');
}

const workerDir = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(workerDir, '../..');
const configRelativePath = 'workers/r2-upload/wrangler.jsonc';
const configPath = resolve(repoRoot, configRelativePath);
const bucketName = process.env.R2_PREVIEW_BUCKET_NAME;

if (!bucketName || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(bucketName)) {
  throw new Error('Missing or invalid R2_PREVIEW_BUCKET_NAME Cloudflare Build variable');
}

const config = {
  name: 'mail-fisica-r2-upload-preview',
  main: 'src/index.ts',
  compatibility_date: '2026-12-27',
  workers_dev: true,
  preview_urls: false,
  keep_vars: true,
  observability: { enabled: false },
  triggers: { crons: [] },
  r2_buckets: [{ binding: 'UPLOAD_BUCKET', bucket_name: bucketName }],
  secrets: { required: ['CLOUDFLARE_UPLOAD_SERVICE_SECRET'] },
};

// The path is Git-ignored. Refuse to overwrite a developer's existing local config.
writeFileSync(configPath, JSON.stringify(config, null, 2), { flag: 'wx' });

try {
  const result = spawnSync(
    'npx',
    ['wrangler', 'deploy', '--config', configRelativePath],
    { cwd: repoRoot, stdio: 'inherit' },
  );

  if (result.error) throw result.error;
  if (result.status === null) {
    console.error(`Wrangler terminated by signal ${result.signal ?? 'unknown'}`);
    process.exitCode = 1;
  } else {
    process.exitCode = result.status;
  }
} finally {
  unlinkSync(configPath);
}
