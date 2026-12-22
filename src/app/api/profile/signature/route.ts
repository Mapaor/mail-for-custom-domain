import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';

const MAX_SIGNATURE_LENGTH = 32 * 1024;

export async function GET() {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const rows = await sql`SELECT signature_enabled, signature_format, signature_editor, signature_html
      FROM public.profiles WHERE id = ${session.user.id}::uuid`;
    if (!rows.length) return Response.json({ error: 'Profile not found' }, { status: 404 });
    const profile = rows[0];
    return Response.json({
      signature_enabled: profile.signature_enabled === true,
      signature_format: profile.signature_format === 'html' ? 'html' : 'editor',
      signature_editor: typeof profile.signature_editor === 'string' ? profile.signature_editor : '',
      signature_html: typeof profile.signature_html === 'string' ? profile.signature_html : '',
    }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Load signature settings error:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}

export async function PATCH(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });
    const input: unknown = await request.json();
    if (!input || typeof input !== 'object') return Response.json({ error: 'Invalid signature settings' }, { status: 400 });
    const value = input as Record<string, unknown>;
    if (typeof value.signature_enabled !== 'boolean' ||
        !['editor', 'html'].includes(String(value.signature_format)) ||
        typeof value.signature_editor !== 'string' || typeof value.signature_html !== 'string' ||
        value.signature_editor.length > MAX_SIGNATURE_LENGTH || value.signature_html.length > MAX_SIGNATURE_LENGTH ||
        /[\u0000]/.test(value.signature_editor) || /[\u0000]/.test(value.signature_html)) {
      return Response.json({ error: 'Invalid signature settings' }, { status: 400 });
    }
    const rows = await sql`UPDATE public.profiles SET signature_enabled = ${value.signature_enabled},
      signature_format = ${value.signature_format}, signature_editor = ${value.signature_editor},
      signature_html = ${value.signature_html}, updated_at = NOW()
      WHERE id = ${session.user.id}::uuid RETURNING id`;
    if (!rows.length) return Response.json({ error: 'Profile not found' }, { status: 404 });
    return Response.json({ success: true }, { headers: { 'Cache-Control': 'private, no-store' } });
  } catch (error) {
    console.error('Save signature settings error:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
