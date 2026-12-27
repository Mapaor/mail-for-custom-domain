import { notFound } from 'next/navigation';
import { requireR2ConformanceActor } from '@/lib/mail/r2-conformance';
import UploadHarness from './UploadHarness';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

export default async function R2ConformancePage() {
  try {
    await requireR2ConformanceActor();
  } catch {
    notFound();
  }

  return <UploadHarness />;
}
