import type { Email } from './types';

function timestamp(email: Email): number {
  return new Date(email.original_date || email.received_at || email.sent_at || email.created_at).getTime();
}

export function groupEmailsIntoThreads(emails: Email[]): Email[][] {
  const groups = new Map<string, Email[]>();
  for (const email of emails) {
    const key = email.conversation_id ? `conversation:${email.conversation_id}` : `email:${email.id}`;
    const group = groups.get(key) ?? [];
    group.push(email);
    groups.set(key, group);
  }
  return [...groups.values()]
    .map(group => group.sort((a, b) => timestamp(a) - timestamp(b)))
    .sort((a, b) => timestamp(b[b.length - 1]) - timestamp(a[a.length - 1]));
}
