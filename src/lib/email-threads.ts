import type { Email } from './types';

function messageIds(value?: string | null): string[] {
  if (!value) return [];
  return value.match(/<[^>]+>|[^\s,]+/g)?.map((id) => id.trim().toLowerCase()) ?? [];
}

function timestamp(email: Email): number {
  return new Date(email.received_at || email.sent_at || email.created_at).getTime();
}

export function groupEmailsIntoThreads(emails: Email[]): Email[][] {
  const parent = emails.map((_, index) => index);
  const messageIndex = new Map<string, number>();

  const find = (index: number): number => {
    if (parent[index] !== index) parent[index] = find(parent[index]);
    return parent[index];
  };
  const join = (left: number, right: number) => {
    const leftRoot = find(left);
    const rightRoot = find(right);
    if (leftRoot !== rightRoot) parent[rightRoot] = leftRoot;
  };

  emails.forEach((email, index) => {
    const ids = [email.message_id, ...messageIds(email.in_reply_to), ...messageIds(email.references)]
      .filter((id): id is string => Boolean(id))
      .flatMap((id) => messageIds(id));
    for (const id of ids) {
      const existingIndex = messageIndex.get(id);
      if (existingIndex === undefined) messageIndex.set(id, index);
      else join(index, existingIndex);
    }
  });

  const groups = new Map<number, Email[]>();
  emails.forEach((email, index) => {
    const root = find(index);
    const group = groups.get(root) ?? [];
    group.push(email);
    groups.set(root, group);
  });

  return [...groups.values()]
    .map((group) => group.sort((a, b) => timestamp(a) - timestamp(b)))
    .sort((a, b) => timestamp(b[b.length - 1]) - timestamp(a[a.length - 1]));
}
