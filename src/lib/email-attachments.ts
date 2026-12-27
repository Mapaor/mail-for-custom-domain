export const MAX_EMAIL_ATTACHMENT_COUNT = 10;
export const MAX_OUTGOING_EMAIL_ATTACHMENT_BYTES = 20 * 1024 * 1024;
export const MAX_INCOMING_EMAIL_ATTACHMENT_BYTES = 4 * 1024 * 1024;
export const MAX_MESSAGE_BODY_WITH_ATTACHMENTS_BYTES = 128 * 1024;

export type AttachmentValidationError = 'too-many' | 'too-large';

export function validateEmailAttachments(
  attachments: readonly { size: number }[],
  maxBytes = MAX_OUTGOING_EMAIL_ATTACHMENT_BYTES
): AttachmentValidationError | null {
  if (attachments.length > MAX_EMAIL_ATTACHMENT_COUNT) return 'too-many';

  const totalSize = attachments.reduce((total, attachment) => total + attachment.size, 0);
  if (totalSize > maxBytes) return 'too-large';

  return null;
}
