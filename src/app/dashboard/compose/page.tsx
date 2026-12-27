import { getEmailAttachmentPolicy } from '@/lib/mail/attachment-policy';
import ComposeClient from './ComposeClient';

export const dynamic = 'force-dynamic';

export default function ComposePage() {
  const { maxOutgoingBytes } = getEmailAttachmentPolicy();
  return <ComposeClient maxAttachmentBytes={maxOutgoingBytes} />;
}
