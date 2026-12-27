import 'server-only';
import { randomUUID } from 'node:crypto';
import { claimR2MarkerAudit, finishR2MarkerAudit } from '@/lib/mail/r2-upload-store';
import { inspectR2Retirement, retireR2Upload } from '@/lib/mail/storage-cloudflare-r2';

/** Audit only durable confirmed-retired keys; never infer authority from a listing. */
export async function auditR2Markers(epoch: string) {
  const deadline = Date.now() + 45_000;
  const lease = randomUUID();
  const page = await claimR2MarkerAudit(epoch, lease);
  if (!page) return { scanned: 0, missing: 0, unexpected: 0, failed: 0, busy: true };
  let scanned = 0;
  let missing = 0;
  let unexpected = 0;
  let failed = 0;
  let lastPath: string | undefined;
  for (const path of page.paths) {
    // Reserve enough time for a five-second HEAD plus a 15-second repair.
    if (Date.now() + 20_000 > deadline) break;
    let status: Awaited<ReturnType<typeof inspectR2Retirement>>;
    try { status = await inspectR2Retirement(path, epoch); }
    catch { failed++; break; } // Do not checkpoint past an uninspected key.
    if (status === 'missing') {
      // Absence is a safety incident even when its idempotent repair succeeds.
      missing++;
      try { await retireR2Upload(path, epoch); }
      catch { failed++; } // Persist the incident even if repair is ambiguous.
    } else if (status === 'unexpected') {
      // Do not hide unexpected content by overwriting it; surface an incident.
      unexpected++;
    }
    scanned++;
    lastPath = path;
  }
  await finishR2MarkerAudit(epoch, lease, { lastPath, scanned, missing, unexpected, complete: page.paths.length === 0 });
  return { scanned, missing, unexpected, failed, busy: false };
}
