import { auth } from '@/lib/auth/server';
import { sql } from '@/lib/neon/server';

export async function PATCH(request: Request) {
  try {
    const { data: session } = await auth.getSession();
    if (!session?.user) return Response.json({ error: 'Unauthorized' }, { status: 401 });

    const body: unknown = await request.json();
    if (!body || typeof body !== 'object' || !('display_name' in body) || typeof body.display_name !== 'string') {
      return Response.json({ error: 'Invalid display name' }, { status: 400 });
    }
    const displayName = body.display_name.trim();
    if (displayName.length > 200 || /[\u0000-\u001f\u007f]/.test(displayName)) {
      return Response.json({ error: 'Invalid display name' }, { status: 400 });
    }
    const rows = await sql`
      UPDATE public.profiles SET display_name = ${displayName}, updated_at = NOW()
      WHERE id = ${session.user.id}::uuid RETURNING id
    `;
    if (!rows.length) return Response.json({ error: 'Profile not found' }, { status: 404 });
    return Response.json({ success: true, display_name: displayName });
  } catch (error) {
    console.error('Update display name error:', error);
    return Response.json({ error: 'Internal server error' }, { status: 500 });
  }
}
