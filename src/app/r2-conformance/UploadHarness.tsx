'use client';

import { useRef, useState } from 'react';

const API = '/api/internal/r2-conformance';
const MAX_BYTES = 4 * 1024 * 1024;
const MAX_FILES = 10;
const REQUEST_TIMEOUT_MS = 65_000;
const buttonClass = 'rounded border border-border px-3 py-2 text-sm hover:bg-control-hover disabled:cursor-not-allowed disabled:opacity-50';

type Row = {
  index: number;
  filename: string;
  size: number;
  id?: string;
  status: string;
  retired?: boolean;
};
type Attachment = { id: string; filename: string; size: number; contentType: string };
type Grant = { id: string; url: string; token: string; contentType: string; expiresAt: string };
type Action =
  | { action: 'reserve'; filename: string; contentType: string; size: number; checksum: string }
  | { action: 'authorize' | 'complete' | 'cancel' | 'status'; id: string }
  | { action: 'cleanup' | 'audit' | 'health' };

class AppRequestError extends Error {
  constructor(readonly status: number) { super('App request failed'); }
}

function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid response');
  return value as Record<string, unknown>;
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/i.test(value);
}

async function appRequest(body: Action): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(API, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      cache: 'no-store',
      redirect: 'error',
      signal: controller.signal,
      body: JSON.stringify(body),
    });
    if (!response.ok) throw new AppRequestError(response.status);
    return object(await response.json());
  } finally {
    clearTimeout(timeout);
  }
}

function attachment(value: unknown): Attachment {
  const data = object(value);
  if (!identifier(data.id) || typeof data.filename !== 'string' ||
      typeof data.size !== 'number' || !Number.isSafeInteger(data.size) || data.size < 0 || data.size > MAX_BYTES ||
      typeof data.contentType !== 'string') throw new Error('Invalid attachment');
  return { id: data.id, filename: data.filename, size: data.size, contentType: data.contentType };
}

async function putOnce(id: string, file: File, contentType: string): Promise<boolean> {
  // Keep the bearer grant in this function only, never in component state or diagnostics.
  let grant: Grant | null = null;
  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    const data = object((await appRequest({ action: 'authorize', id })).upload);
    if (data.id !== id || typeof data.url !== 'string' || typeof data.token !== 'string' || !data.token ||
        data.contentType !== contentType || typeof data.expiresAt !== 'string' ||
        !Number.isFinite(Date.parse(data.expiresAt)) || Date.parse(data.expiresAt) <= Date.now()) {
      throw new Error('Invalid authorization');
    }
    const url = new URL(data.url);
    if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
        url.pathname !== `/v1/uploads/${id}`) throw new Error('Invalid upload destination');
    grant = { id, url: url.href, token: data.token, contentType, expiresAt: data.expiresAt };
    // Do not retain the parsed authorization response while the PUT is in flight.
    delete data.token;
    timeout = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS);
    const response = await fetch(grant.url, {
      method: 'PUT',
      headers: { Authorization: `Bearer ${grant.token}`, 'Content-Type': grant.contentType },
      body: file,
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal: controller.signal,
    });
    const ok = response.ok;
    // Worker response bodies are not diagnostics and must not be displayed.
    if (response.body) await response.body.cancel();
    return ok;
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
    grant = null;
  }
}

async function verify(id: string): Promise<void> {
  const result = attachment((await appRequest({ action: 'complete', id })).attachment);
  if (result.id !== id) throw new Error('Invalid completion');
}

const serverStates: Record<string, string> = {
  reserved: 'Reserved',
  issued: 'Authorization issued',
  admitted: 'Upload admitted; verification required',
  verified: 'Verified',
  retiring: 'Retirement pending',
  retired: 'Retired',
};

export default function UploadHarness() {
  const [files, setFiles] = useState<File[]>([]);
  const [rows, setRows] = useState<Row[]>([]);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('Select synthetic test files only.');
  const [health, setHealth] = useState('Health has not been checked.');
  const locked = useRef(false);
  const totalBytes = files.reduce((total, file) => total + file.size, 0);

  function update(index: number, patch: Partial<Row>) {
    setRows(current => current.map(row => row.index === index ? { ...row, ...patch } : row));
  }

  async function exclusive(task: () => Promise<void>) {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    try {
      await task();
    } catch {
      setNotice('Operation failed or timed out. Refresh status before deciding what to do next.');
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }

  async function start() {
    if (rows.length || !files.length || files.length > MAX_FILES || totalBytes > MAX_BYTES) return;
    await exclusive(async () => {
      const batch = files;
      setRows(batch.map((file, index) => ({ index, filename: file.name, size: file.size, status: 'Queued' })));
      setFiles([]);
      setNotice('Uploading sequentially. Each reservation gets at most one Worker PUT.');
      for (const [index, file] of batch.entries()) {
        let id: string | undefined;
        try {
          update(index, { status: 'Hashing synthetic bytes' });
          const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer());
          const checksum = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
          update(index, { status: 'Reserving' });
          const reserved = attachment((await appRequest({
            action: 'reserve', filename: file.name, contentType: file.type || 'application/octet-stream',
            size: file.size, checksum,
          })).attachment);
          id = reserved.id;
          update(index, { id, filename: reserved.filename, size: reserved.size, status: 'Authorizing / uploading once' });
          if (reserved.size !== file.size) throw new Error('Invalid reserved size');
          const putOK = await putOnce(id, file, reserved.contentType);
          // Even a network, CORS, timeout, or HTTP failure can hide a committed write.
          update(index, { status: 'Verifying with app (no further PUT)' });
          try {
            await verify(id);
            update(index, { status: putOK ? 'Ready — verified' : 'Ready — verified after ambiguous upload response' });
          } catch {
            update(index, { status: 'Verification not confirmed. Retry verification or retire; do not upload again.' });
          }
        } catch {
          update(index, { status: id
            ? 'Upload not confirmed. Refresh status, retry verification, or retire.'
            : 'Reservation not confirmed. It may exist; cleanup may be needed after expiry.' });
        }
      }
      setNotice('Run finished. No PUT retries were made. Use the app-only controls below to resolve uncertain results.');
    });
  }

  async function rowAction(row: Row, action: 'complete' | 'cancel' | 'status') {
    const id = row.id;
    if (!id) return;
    await exclusive(async () => {
      try {
        if (action === 'complete') {
          update(row.index, { status: 'Retrying verification only (no PUT)' });
          await verify(id);
          update(row.index, { status: 'Ready — verified' });
        } else if (action === 'cancel') {
          const result = await appRequest({ action, id });
          if (result.ok !== true) throw new Error('Retirement not confirmed');
          update(row.index, { status: 'Retirement requested. Run cleanup to process pending work.', retired: true });
        } else {
          const result = object((await appRequest({ action, id })).upload);
          if (result.id !== id || typeof result.state !== 'string' ||
              !Object.hasOwn(serverStates, result.state)) throw new Error('Invalid status');
          update(row.index, {
            status: `Server status: ${serverStates[result.state]}`,
            retired: result.state === 'retiring' || result.state === 'retired',
          });
        }
      } catch (error) {
        if (action === 'status' && error instanceof AppRequestError && error.status === 409) {
          update(row.index, { status: 'Unavailable or retired. Ownership metadata is removed after confirmed retirement.' });
        } else {
          update(row.index, { status: 'App operation failed or timed out. No PUT was attempted. Refresh status or retry verification.' });
        }
      }
    });
  }

  async function cleanup() {
    await exclusive(async () => {
      setNotice('Running cleanup for the current conformance grant…');
      const result = await appRequest({ action: 'cleanup' });
      if (typeof result.retired !== 'number' || !Number.isSafeInteger(result.retired) || result.retired < 0 ||
          typeof result.failed !== 'number' || !Number.isSafeInteger(result.failed) || result.failed < 0) {
        throw new Error('Invalid cleanup result');
      }
      setNotice(`Cleanup: ${result.retired} retired; ${result.failed} failed. Failures can include work outside the current grant. Refresh individual statuses as needed.`);
    });
  }

  async function diagnostics(action: 'health' | 'audit') {
    await exclusive(async () => {
      if (action === 'audit') {
        try {
          const result = await appRequest({ action });
          setNotice(result.busy ? 'Audit is already leased or its next daily cycle is not due.' : 'Bounded marker audit pass completed. More pages may remain.');
        } catch {
          setNotice('Audit failed or found a safety incident. Inspect health and operator logs; do not delete markers.');
        }
        return;
      }
      const result = object((await appRequest({ action })).health);
      const names = ['activeObjects', 'unreferencedBytes', 'pendingRetirements', 'oldestPendingSeconds', 'markerSlots', 'confirmedMarkers', 'missingMarkers', 'unexpectedMarkers'];
      if (!names.every(name => typeof result[name] === 'number' && Number.isSafeInteger(result[name]) && (result[name] as number) >= 0)) throw new Error('Invalid health');
      setHealth(names.map(name => `${name}: ${result[name]}`).join(' · '));
    });
  }

  return (
    <main className="min-h-screen bg-canvas px-4 py-10 text-foreground sm:px-8">
      <div className="mx-auto max-w-5xl space-y-6">
        <header className="space-y-3">
          <p className="text-sm font-semibold uppercase tracking-wide text-accent">Internal preview diagnostic</p>
          <h1 className="appearance-heading text-3xl">R2 upload conformance harness</h1>
          <p className="text-muted">Milestone 2 synthetic testing only. This is not production compose and does not send mail or enable production uploads.</p>
        </header>

        <section aria-labelledby="safety-title" className="space-y-2 rounded-lg border border-border bg-surface p-5">
          <h2 id="safety-title" className="font-semibold">Synthetic data only</h2>
          <p className="text-sm text-muted">Do not select personal, confidential, or real email attachments. Selected bytes go to the isolated conformance upload service. File contents are never shown here.</p>
          <p className="text-sm text-muted">At most 10 files and 4 MiB (4,194,304 bytes) total per run, including zero-byte files. Uploads run sequentially. Server quotas remain authoritative, including previous runs.</p>
          <p className="text-sm text-muted">A failed upload response is ambiguous. Retry verification never retries the PUT. Retirement is explicit and leaves permanent empty fencing markers; this page never deletes markers automatically.</p>
        </section>

        <section aria-labelledby="selection-title" className="space-y-4 rounded-lg border border-border bg-surface p-5">
          <h2 id="selection-title" className="font-semibold">Select a synthetic batch</h2>
          <label className="block space-y-2 text-sm">
            <span>Synthetic files (10 maximum; 4 MiB combined)</span>
            <input
              type="file"
              multiple
              disabled={busy || rows.length > 0}
              className="block w-full rounded border border-border p-2 disabled:opacity-50"
              onChange={event => {
                const selected = Array.from(event.currentTarget.files ?? []);
                if (selected.length > MAX_FILES || selected.reduce((sum, file) => sum + file.size, 0) > MAX_BYTES) {
                  event.currentTarget.value = '';
                  setFiles([]);
                  setNotice('Selection rejected: choose at most 10 files totaling no more than 4 MiB.');
                  return;
                }
                setFiles(selected);
                setNotice('Synthetic selection accepted. Starting will reserve and upload each file once.');
              }}
            />
          </label>
          <p className="text-sm text-muted">Selected: {files.length} files, {totalBytes.toLocaleString('en-US')} bytes. One batch per page load; reloading does not retire reservations.</p>
          {files.length > 0 && (
            <ul className="list-inside list-disc break-all text-sm text-muted">
              {files.map((file, index) => <li key={index}>{file.name} — {file.size.toLocaleString('en-US')} bytes</li>)}
            </ul>
          )}
          <div className="flex flex-wrap gap-3">
            <button type="button" className={buttonClass} disabled={busy || rows.length > 0 || !files.length} onClick={() => void start()}>Start sequential upload</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void cleanup()}>Run cleanup</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void diagnostics('audit')}>Audit markers</button>
            <button type="button" className={buttonClass} disabled={busy} onClick={() => void diagnostics('health')}>Refresh health</button>
          </div>
          <p role="status" aria-live="polite" className="text-sm text-muted">{notice}</p>
          <p className="break-words text-xs text-muted">{health}</p>
        </section>

        {rows.length > 0 && (
          <section aria-labelledby="results-title" className="space-y-4" aria-busy={busy}>
            <h2 id="results-title" className="text-xl font-semibold">Upload diagnostics</h2>
            <ul className="space-y-3">
              {rows.map(row => (
                <li key={row.index} className="space-y-3 rounded-lg border border-border bg-surface p-5">
                  <p className="break-all font-medium">{row.filename} <span className="text-sm font-normal text-muted">({row.size.toLocaleString('en-US')} bytes)</span></p>
                  {row.id && <p className="break-all font-mono text-xs text-muted">ID: {row.id}</p>}
                  <p role="status" className="text-sm">{row.status}</p>
                  {row.id && (
                    <div className="flex flex-wrap gap-2">
                      <button type="button" className={buttonClass} disabled={busy || row.retired} onClick={() => void rowAction(row, 'complete')}>Retry verification</button>
                      <button type="button" className={buttonClass} disabled={busy || row.retired} onClick={() => void rowAction(row, 'cancel')}>Retire</button>
                      <button type="button" className={buttonClass} disabled={busy} onClick={() => void rowAction(row, 'status')}>Refresh status</button>
                    </div>
                  )}
                </li>
              ))}
            </ul>
          </section>
        )}
      </div>
    </main>
  );
}
