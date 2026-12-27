import { handleR2ConformanceAction } from '@/lib/mail/r2-conformance';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 90;
export const POST = handleR2ConformanceAction;
