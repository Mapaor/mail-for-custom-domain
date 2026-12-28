import { notFound } from 'next/navigation';
import { auth, getAuthToken } from '@/lib/auth/server';
import { createAuthedClient } from '@/lib/neon/client';
import { R2ConformanceConfigError, r2ConformanceContext } from '@/lib/mail/r2-conformance';
import UploadHarness from './UploadHarness';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

const issueMessages = {
  not_preview_deployment: 'This page is available only on a Vercel Preview deployment.',
  conformance_flag_not_enabled: 'R2_UPLOAD_CONFORMANCE_ENABLED must be exactly true.',
  invalid_storage_method: 'STORAGE_METHOD must be unset or vercel-blob.',
  missing_deployment_identity: 'Vercel deployment identity is missing.',
  invalid_deployment_url: 'Vercel deployment URL is invalid.',
  missing_or_invalid_upload_url: 'CLOUDFLARE_UPLOAD_URL is missing or must be an HTTPS origin without a path or trailing slash.',
  upload_url_must_differ_from_app_origin: 'CLOUDFLARE_UPLOAD_URL must be the separate upload Worker origin, not the app origin.',
  upload_allowed_origins_must_match_preview_origin: 'CLOUDFLARE_UPLOAD_ALLOWED_ORIGINS must contain only https://preview.fisica.cat.',
  missing_or_invalid_bucket_epoch: 'CLOUDFLARE_UPLOAD_BUCKET_EPOCH is missing or invalid.',
  missing_or_invalid_service_secret: 'CLOUDFLARE_UPLOAD_SERVICE_SECRET is missing or must be 32–1024 UTF-8 bytes.',
  missing_or_invalid_test_owner_ids: 'R2_UPLOAD_CONFORMANCE_TEST_OWNERS must contain unique canonical UUIDs (maximum 20).',
  missing_or_mismatched_preview_database_host: 'R2_UPLOAD_CONFORMANCE_DATABASE_HOST is missing or does not match the Neon Preview database URL hostname.',
  missing_or_mismatched_preview_bucket: 'R2_UPLOAD_CONFORMANCE_BUCKET must match CLOUDFLARE_R2_BUCKET.',
  missing_r2_credentials: 'One or more required CLOUDFLARE_R2_* credentials are missing.',
} as const;

export default async function R2ConformancePage() {
  let context;
  try {
    context = r2ConformanceContext();
  } catch (error) {
    if (error instanceof R2ConformanceConfigError && process.env.VERCEL === '1' && process.env.VERCEL_ENV === 'preview') {
      return <main className="mx-auto max-w-2xl p-6" role="alert">
        <h1 className="text-xl font-semibold">R2 conformance is not configured</h1>
        <p className="mt-3">{issueMessages[error.issue]}</p>
        <p className="mt-3 text-sm">No secret values are shown. Correct the Preview environment settings and redeploy.</p>
      </main>;
    }
    notFound();
  }

  const { data: session, error } = await auth.getSession({ query: { disableCookieCache: 'true' } });
  const owner = session?.user?.id;
  if (error || !owner || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{4}-[a-f\d]{12}$/i.test(owner)) {
    return <main className="mx-auto max-w-2xl p-6" role="alert">
      <h1 className="text-xl font-semibold">Server session not detected</h1>
      <p className="mt-3">The page did not receive a valid Neon Auth session from this request. Check that the browser sends the Neon Auth session cookie to this Preview hostname, and that the session is valid for this Neon Auth project. No cookie or account values are shown.</p>
    </main>;
  }

  const { data: tokenData, error: tokenError } = await getAuthToken();
  if (tokenError || typeof tokenData?.token !== 'string') {
    return <main className="mx-auto max-w-2xl p-6" role="alert">
      <h1 className="text-xl font-semibold">Could not verify the server session</h1>
      <p className="mt-3">Better Auth did not provide a usable server token for this request. No token values are shown.</p>
    </main>;
  }

  const { data: profile, error: profileError } = await createAuthedClient(tokenData.token)
    .from('profiles').select('role').eq('id', owner).single();
  if (profileError || !profile || profile.role !== 'admin') {
    return <main className="mx-auto max-w-2xl p-6" role="alert">
      <h1 className="text-xl font-semibold">Admin role not verified</h1>
      <p className="mt-3">The signed-in account does not have a verified admin profile in the Preview database. Confirm you are using the disposable Preview branch and that its profile role is admin.</p>
    </main>;
  }
  if (!context.owners.includes(owner)) {
    return <main className="mx-auto max-w-2xl p-6" role="alert">
      <h1 className="text-xl font-semibold">This admin is not enabled for R2 conformance</h1>
      <p className="mt-3">Add this synthetic account’s canonical UUID to the Preview-only R2_UPLOAD_CONFORMANCE_TEST_OWNERS setting, then redeploy. The UUID is not displayed.</p>
    </main>;
  }

  return <UploadHarness />;
}
