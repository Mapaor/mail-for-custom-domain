import ForgotPasswordForm from './ForgotPasswordForm';

const APEX_DOMAIN = (process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com').replace(/\.$/, '').toLowerCase();

export default function ForgotPasswordPage() {
  return <ForgotPasswordForm apexDomain={APEX_DOMAIN} />;
}
