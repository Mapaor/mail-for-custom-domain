import { handleR2ConformanceService } from '@/lib/mail/r2-conformance';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;
export async function POST(request: Request) { return handleR2ConformanceService(request, 'cleanup'); }
