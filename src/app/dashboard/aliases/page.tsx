'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { AlertCircle, AtSign, Check, Copy, Plus, RefreshCw, Save, Trash2, UserMinus, UserPlus, X, XCircle } from 'lucide-react';
import Header from '@/components/Header';
import { isSimpleForwardingAlias, MAX_FORWARD_EMAIL_RECIPIENTS } from '@/lib/forward-email-rules';

interface AliasRule {
  alias: string | null;
  emailRecipients: string[];
  otherTargets: string[];
  rawTargets: string[];
  recordCount: number;
  hasDnsRule: boolean;
  profile: { id: string; email: string; forwardTo: string | null; role: string } | null;
  invitation: { expiresAt: string } | null;
}

function parseRecipientInput(value: string): string[] {
  return [...new Set(value.split(/[\n,]+/).map((recipient) => recipient.trim()).filter(Boolean))];
}

function isValidEmail(value: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value);
}

function isWebhookTarget(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

type RuleFilter = 'all' | 'users' | 'aliases';

export default function AliasManagementPage() {
  const t = useTranslations('Dashboard');
  const formSectionRef = useRef<HTMLElement | null>(null);
  const [rules, setRules] = useState<AliasRule[]>([]);
  const [apexDomain, setApexDomain] = useState('');
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [editingAlias, setEditingAlias] = useState<string | null>(null);
  const [aliasInput, setAliasInput] = useState('');
  const [recipientsInput, setRecipientsInput] = useState('');
  const [ruleFilter, setRuleFilter] = useState<RuleFilter>('aliases');
  const [invitationLinks, setInvitationLinks] = useState<Record<string, string>>({});
  const [copiedInvitationAlias, setCopiedInvitationAlias] = useState<string | null>(null);

  const fetchRules = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const response = await fetch('/api/admin/aliases');
      const data = await response.json();
      if (!response.ok || !data.success) {
        setError(data.error === 'Unauthorized'
          ? t('aliases.unauthorized')
          : data.error === 'Forbidden: Admin access required'
            ? t('aliases.adminRequired')
            : data.error || t('aliases.loadError'));
        return;
      }
      setRules(data.rules);
      setApexDomain(data.apexDomain);
    } catch (fetchError) {
      console.error('Failed to load alias rules:', fetchError);
      setError(t('aliases.connectionError'));
    } finally {
      setIsLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void fetchRules();
  }, [fetchRules]);

  const resetForm = () => {
    setEditingAlias(null);
    setAliasInput('');
    setRecipientsInput('');
  };

  const beginEdit = (rule: AliasRule) => {
    if (!rule.alias || !isSimpleForwardingAlias(rule.alias)) return;
    setEditingAlias(rule.alias);
    setAliasInput(rule.alias);
    setRecipientsInput(rule.emailRecipients.join('\n'));
    setError(null);
    setNotice(null);
    window.requestAnimationFrame(() => {
      formSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const saveRule = async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const alias = aliasInput.trim().toLowerCase();
    const recipients = parseRecipientInput(recipientsInput);
    if (!isSimpleForwardingAlias(alias)) {
      setError(t('aliases.invalidAlias'));
      return;
    }
    if (recipients.length === 0) {
      setError(t('aliases.recipientRequired'));
      return;
    }
    if (recipients.length > MAX_FORWARD_EMAIL_RECIPIENTS) {
      setError(t('aliases.tooManyRecipients'));
      return;
    }
    if (recipients.some((recipient) => !isValidEmail(recipient))) {
      setError(t('aliases.invalidRecipient'));
      return;
    }

    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/admin/aliases', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias, recipients }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setError(data.error || t('aliases.saveError'));
        return;
      }
      setNotice(t('aliases.saveSuccess', { address: `${alias}@${apexDomain}` }));
      resetForm();
      await fetchRules();
    } catch (saveError) {
      console.error('Failed to save alias rule:', saveError);
      setError(t('aliases.connectionError'));
    } finally {
      setIsSaving(false);
    }
  };

  const markInvitationCopied = (alias: string) => {
    setCopiedInvitationAlias(alias);
    window.setTimeout(() => {
      setCopiedInvitationAlias((current) => current === alias ? null : current);
    }, 2000);
  };

  const createInvitation = async (alias: string, copyImmediately = false) => {
    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/admin/alias-invitations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ alias }),
      });
      const data = await response.json();
      if (!response.ok || !data.success || typeof data.url !== 'string') {
        setError(data.error || t('aliases.invitationCreateError'));
        return;
      }
      setInvitationLinks((current) => ({ ...current, [alias]: data.url }));
      setRules((current) => current.map((rule) => rule.alias === alias
        ? { ...rule, invitation: { expiresAt: data.expiresAt } }
        : rule));
      setNotice(t('aliases.invitationCreated', { address: `${alias}@${apexDomain}` }));
      let copyFailed = false;
      if (copyImmediately) {
        try {
          await navigator.clipboard.writeText(data.url);
          markInvitationCopied(alias);
          setNotice(t('aliases.invitationCopied'));
        } catch {
          copyFailed = true;
        }
      }
      if (copyFailed) setError(t('aliases.invitationCopyError'));
    } catch (inviteError) {
      console.error('Failed to create or copy alias invitation:', inviteError);
      setError(t('aliases.invitationCreateError'));
    } finally {
      setIsSaving(false);
    }
  };

  const copyInvitation = async (alias: string) => {
    const existingLink = invitationLinks[alias];
    if (!existingLink) {
      await createInvitation(alias, true);
      return;
    }
    try {
      await navigator.clipboard.writeText(existingLink);
      markInvitationCopied(alias);
      setNotice(t('aliases.invitationCopied'));
      setError(null);
    } catch (copyError) {
      console.error('Failed to copy alias invitation link:', copyError);
      setError(t('aliases.invitationCopyError'));
    }
  };

  const revokeInvitation = async (alias: string) => {
    if (!window.confirm(t('aliases.confirmRevokeInvitation', { address: `${alias}@${apexDomain}` }))) return;
    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/alias-invitations?alias=${encodeURIComponent(alias)}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setError(data.error || t('aliases.invitationRevokeError'));
        return;
      }
      setInvitationLinks((current) => {
        const next = { ...current };
        delete next[alias];
        return next;
      });
      setCopiedInvitationAlias((current) => current === alias ? null : current);
      setRules((current) => current.map((rule) => rule.alias === alias
        ? { ...rule, invitation: null }
        : rule));
      setNotice(t('aliases.invitationRevoked', { address: `${alias}@${apexDomain}` }));
    } catch (revokeError) {
      console.error('Failed to revoke alias invitation:', revokeError);
      setError(t('aliases.invitationRevokeError'));
    } finally {
      setIsSaving(false);
    }
  };

  const convertToDnsOnly = async (rule: AliasRule) => {
    if (!rule.alias || !rule.profile) return;
    const address = `${rule.alias}@${apexDomain}`;
    if (!window.confirm(t('aliases.confirmDemote', { address, email: rule.profile.email }))) return;
    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch('/api/admin/aliases/demote', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ userId: rule.profile.id }),
      });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setError(data.error || t('aliases.demoteError'));
        return;
      }
      setNotice(data.webhookRemoved
        ? t('aliases.demoteSuccess', { address })
        : t('aliases.demoteWebhookError', { address }));
      if (editingAlias === rule.alias) resetForm();
      await fetchRules();
    } catch (demoteError) {
      console.error('Failed to convert user to DNS-only alias:', demoteError);
      setError(t('aliases.demoteError'));
    } finally {
      setIsSaving(false);
    }
  };

  const clearRecipients = async (alias: string) => {
    if (!window.confirm(t('aliases.confirmClear', { address: `${alias}@${apexDomain}` }))) return;
    setIsSaving(true);
    setError(null);
    setNotice(null);
    try {
      const response = await fetch(`/api/admin/aliases?alias=${encodeURIComponent(alias)}`, { method: 'DELETE' });
      const data = await response.json();
      if (!response.ok || !data.success) {
        setError(data.error || t('aliases.deleteError'));
        return;
      }
      setNotice(t('aliases.clearSuccess', { address: `${alias}@${apexDomain}` }));
      if (editingAlias === alias) resetForm();
      await fetchRules();
    } catch (deleteError) {
      console.error('Failed to clear alias destinations:', deleteError);
      setError(t('aliases.connectionError'));
    } finally {
      setIsSaving(false);
    }
  };

  const visibleRules = rules.filter((rule) => ruleFilter === 'all'
    || (ruleFilter === 'users' ? !!rule.profile : !rule.profile));
  const editedRule = editingAlias ? rules.find((rule) => rule.alias === editingAlias) : undefined;
  const normalizedAlias = aliasInput.trim().toLowerCase();
  const recipients = parseRecipientInput(recipientsInput);
  const aliasIsAvailable = !rules.some((rule) => rule.alias?.toLowerCase() === normalizedAlias && rule.alias !== editingAlias);
  const recipientsChanged = !editingAlias || (!!editedRule && (
    recipients.length !== editedRule.emailRecipients.length ||
    recipients.some((recipient, index) => recipient !== editedRule.emailRecipients[index])
  ));
  const canSaveRule = isSimpleForwardingAlias(normalizedAlias) && aliasIsAvailable && recipientsChanged &&
    recipients.length > 0 && recipients.length <= MAX_FORWARD_EMAIL_RECIPIENTS &&
    recipients.every(isValidEmail);

  return (
    <div className="flex flex-col h-full">
      <Header title={t('aliases.title')} onRefresh={() => void fetchRules()} isRefreshing={isLoading} />
      <div className="flex-1 overflow-y-auto p-4 sm:p-6">
        <div className="mx-auto max-w-5xl space-y-6">


          <div role="group" aria-label={t('aliases.filterLabel')} className="inline-flex rounded-[var(--appearance-panel-radius)] border border-border-strong bg-surface p-1 dark:border-border">
            {(['aliases', 'users', 'all'] as const).map((filter) => (
              <button
                key={filter}
                type="button"
                aria-pressed={ruleFilter === filter}
                onClick={() => setRuleFilter(filter)}
                className={`rounded-md px-4 py-2 text-sm font-medium transition-colors ${ruleFilter === filter
                  ? 'bg-action text-accent-foreground'
                  : 'text-muted hover:bg-surface-raised dark:text-muted'}`}
              >
                {t(`aliases.filters.${filter}`)}
              </button>
            ))}
          </div>

          {error && (
            <div role="alert" className="flex items-start gap-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-900 dark:bg-red-950/30 dark:text-red-300">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}
          {notice && (
            <div role="status" className="rounded-lg border border-green-200 bg-green-50 p-4 text-sm text-green-700 dark:border-green-900 dark:bg-green-950/30 dark:text-green-300">
              {notice} {t('aliases.propagationNote')}
            </div>
          )}

          <section ref={formSectionRef} className="scroll-mt-4 rounded-[var(--appearance-panel-radius)] border border-border bg-surface p-4 shadow-sm [html:not([data-appearance=default])_&]:shadow-none sm:p-6">
            <div className="mb-4 flex items-center justify-between gap-3">
              <div>
                <h2 className="text-lg appearance-heading text-foreground">
                  {editingAlias ? t('aliases.editRule') : t('aliases.addRule')}
                </h2>
                <p className="mt-1 text-sm text-muted dark:text-subtle">{t('aliases.formDescription')}</p>
              </div>
              {editingAlias && (
                <button type="button" onClick={resetForm} aria-label={t('aliases.cancel')} className="rounded-md p-2 text-subtle hover:bg-surface-raised dark:hover:bg-surface-raised">
                  <X className="h-5 w-5" />
                </button>
              )}
            </div>
            <form onSubmit={saveRule} className="grid min-w-0 gap-4 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_auto] md:items-end">
              <div className="min-w-0">
                <label htmlFor="alias-name" className="mb-1 block text-sm font-medium text-control dark:text-muted">{t('aliases.alias')}</label>
                <div className="appearance-focus-border flex min-w-0 overflow-hidden rounded-[var(--appearance-panel-radius)]">
                  <input
                    id="alias-name"
                    value={aliasInput}
                    onChange={(event) => setAliasInput(event.target.value.toLowerCase())}
                    disabled={isSaving || !!editingAlias}
                    placeholder={t('aliases.aliasPlaceholder')}
                    className="min-w-0 flex-1 border-0 bg-transparent px-3 py-2 text-foreground outline-none max-sm:py-1.5 max-sm:text-sm dark:text-foreground"
                  />
                  <span className="flex shrink-0 items-center border-l border-control-border bg-canvas px-3 text-sm text-subtle dark:border-border dark:bg-surface-raised dark:text-muted">@{apexDomain || '…'}</span>
                </div>
                {normalizedAlias && isSimpleForwardingAlias(normalizedAlias) && !aliasIsAvailable && (
                  <p className="mt-1 text-xs text-red-700 dark:text-red-300">{t('aliases.aliasUnavailable')}</p>
                )}
              </div>
              <div className="min-w-0">
                <label htmlFor="alias-recipients" className="mb-1 block text-sm font-medium text-control dark:text-muted">{t('aliases.recipients')}</label>
                <textarea
                  id="alias-recipients"
                  value={recipientsInput}
                  onChange={(event) => setRecipientsInput(event.target.value)}
                  disabled={isSaving}
                  rows={3}
                  placeholder={t('aliases.recipientPlaceholder', { domain: apexDomain || 'yourdomain.com' })}
                  className="appearance-focus-border appearance-no-resize block w-full min-w-0 max-w-full rounded-[var(--appearance-panel-radius)] bg-transparent px-3 py-2 text-foreground max-sm:h-20 max-sm:py-1.5 max-sm:text-sm dark:text-foreground"
                />
              </div>
              <div className="flex flex-wrap gap-2 md:flex-col">
                <button type="submit" disabled={isSaving || isLoading || !canSaveRule} className="inline-flex items-center justify-center gap-2 appearance-control !px-4 !py-2.5 bg-action font-medium text-accent-foreground hover:bg-action-hover disabled:cursor-default disabled:opacity-100 disabled:bg-gray-300 disabled:text-gray-600 disabled:hover:bg-gray-300 dark:disabled:bg-gray-700 dark:disabled:text-gray-300">
                  {isSaving ? <RefreshCw className="h-4 w-4 animate-spin" /> : editingAlias ? <Save className="h-4 w-4" /> : <Plus className="h-4 w-4" />}
                  {isSaving ? t('aliases.saving') : editingAlias ? t('aliases.save') : t('aliases.add')}
                </button>
                {editingAlias && editedRule && editedRule.emailRecipients.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void clearRecipients(editingAlias)}
                    disabled={isSaving}
                    className="inline-flex items-center justify-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/30"
                  >
                    <Trash2 className="h-4 w-4" />
                    {t(editedRule.profile ? 'aliases.clearForwarding' : 'aliases.deleteAlias')}
                  </button>
                )}
              </div>
            </form>
          </section>

          <section className="overflow-hidden rounded-[var(--appearance-panel-radius)] border border-border bg-surface shadow-sm [html:not([data-appearance=default])_&]:shadow-none dark:border-border dark:bg-surface">
            <div className="flex items-center justify-between border-b border-border px-4 py-4 dark:border-border sm:px-6">
              <div>
                <h2 className="text-lg appearance-heading text-foreground">{t('aliases.activeRules')}</h2>
                <p className="mt-1 text-sm text-muted dark:text-subtle">{t('aliases.ruleCount', { count: visibleRules.length })}</p>
              </div>
              <button type="button" onClick={() => void fetchRules()} disabled={isLoading} aria-label={t('aliases.refresh')} className="appearance-icon-control inline-flex shrink-0 items-center justify-center border border-border-strong p-2 text-muted hover:bg-control-hover disabled:opacity-50 dark:border-control-border dark:text-muted dark:hover:bg-surface-raised">
                <RefreshCw className={`h-4 w-4 ${isLoading ? 'animate-spin' : ''}`} />
              </button>
            </div>

            {isLoading ? (
              <p className="p-8 text-center text-sm text-subtle">{t('aliases.loading')}</p>
            ) : rules.length === 0 ? (
              <div className="p-10 text-center text-subtle">
                <AtSign className="mx-auto mb-3 h-8 w-8 opacity-50" />
                <p>{t('aliases.empty')}</p>
              </div>
            ) : visibleRules.length === 0 ? (
              <p className="p-8 text-center text-sm text-subtle">{t('aliases.emptyFiltered')}</p>
            ) : (
              <div className="divide-y divide-border">
                {visibleRules.map((rule, index) => {
                  const editable = !!rule.alias && isSimpleForwardingAlias(rule.alias);
                  return (
                    <article key={`${rule.alias ?? 'catch-all'}-${index}`} className="p-4 sm:p-6">
                      <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-2">
                            <h3 className="font-mono font-semibold text-foreground">
                              {rule.alias ? `${rule.alias}@${apexDomain}` : `*@${apexDomain}`}
                            </h3>
                            {rule.profile ? (
                              <span className="rounded-full bg-green-100 px-2.5 py-0.5 text-xs font-medium text-green-800 dark:bg-green-900/40 dark:text-green-300">{t('aliases.appInbox')}</span>
                            ) : (
                              <span className="rounded-full bg-surface-raised px-2.5 py-0.5 text-xs font-medium text-control dark:bg-surface-raised dark:text-muted">{t('aliases.dnsOnly')}</span>
                            )}
                            {!rule.hasDnsRule && <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-xs font-medium text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">{t('aliases.missingDns')}</span>}
                          </div>
                          {rule.profile && <p className="mt-1 text-xs text-subtle">{t('aliases.userEmail', { email: rule.profile.email })}</p>}
                          {rule.invitation && !rule.profile && <p className="mt-1 text-xs text-accent-hover dark:text-accent-soft-foreground">{t('aliases.invitationActive', { expires: new Date(rule.invitation.expiresAt).toLocaleDateString() })}</p>}
                          <div className="mt-3 space-y-2">
                            {rule.emailRecipients.length > 0 ? (
                              <div>
                                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-subtle">{t('aliases.emailDestinations')}</p>
                                <ul className="flex flex-wrap gap-2">
                                  {rule.emailRecipients.map((recipient) => (
                                    <li key={recipient} className="rounded-md bg-accent-soft px-2.5 py-1 font-mono text-sm text-accent-strong dark:bg-accent-subtle dark:text-accent-soft-foreground">{recipient}</li>
                                  ))}
                                </ul>
                              </div>
                            ) : null}
                            {rule.otherTargets.filter(isWebhookTarget).length > 0 && (
                              <div>
                                <p className="mb-1 text-xs font-medium text-muted dark:text-subtle">{t('aliases.webhookEnabled')}</p>
                                <ul className="flex flex-wrap gap-2">
                                  {rule.otherTargets.filter(isWebhookTarget).map((target) => (
                                    <li key={target} className="w-fit max-w-full">
                                      <a href={target} target="_blank" rel="noreferrer" className="inline-block w-fit max-w-full break-all font-mono text-xs text-muted underline underline-offset-2 hover:text-foreground dark:text-muted dark:hover:text-foreground">{target}</a>
                                    </li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {rule.otherTargets.filter((target) => !isWebhookTarget(target)).length > 0 && (
                              <div>
                                <p className="mb-1 text-xs font-medium text-muted dark:text-subtle">{t('aliases.otherRuleTargets')}</p>
                                <ul className="flex flex-wrap gap-2">
                                  {rule.otherTargets.filter((target) => !isWebhookTarget(target)).map((target) => (
                                    <li key={target} className="w-fit max-w-full break-all font-mono text-xs text-muted dark:text-muted">{target}</li>
                                  ))}
                                </ul>
                              </div>
                            )}
                            {rule.rawTargets.some((target) => target.startsWith('/') || target.startsWith('!')) && (
                              <details className="text-xs text-subtle">
                                <summary className="cursor-pointer">{t('aliases.advancedRule')}</summary>
                                <code className="mt-1 block break-all">{rule.rawTargets.join(', ')}</code>
                              </details>
                            )}
                          </div>
                        </div>
                        {editable && (
                          <div className="flex min-w-0 shrink-0 flex-wrap gap-2 sm:w-64 sm:justify-end">
                            {rule.profile && (
                              <button
                                type="button"
                                onClick={() => void convertToDnsOnly(rule)}
                                disabled={isSaving}
                                className="inline-flex items-center gap-2 rounded-lg border border-amber-200 px-3 py-2 text-sm font-medium text-amber-800 hover:bg-amber-50 disabled:opacity-50 dark:border-amber-900 dark:text-amber-300 dark:hover:bg-amber-950/30"
                              >
                                <UserMinus className="h-4 w-4" />
                                {t('aliases.demote')}
                              </button>
                            )}
                            {!rule.profile && rule.invitation && invitationLinks[rule.alias!] && (
                              <div className="basis-full">
                                <label htmlFor={`alias-invite-${rule.alias}`} className="mb-1 block text-xs font-medium text-subtle">{t('aliases.invitationLink')}</label>
                                <input
                                  id={`alias-invite-${rule.alias}`}
                                  type="text"
                                  readOnly
                                  value={invitationLinks[rule.alias!]}
                                  onFocus={(event) => event.currentTarget.select()}
                                  className="w-full rounded-md border border-border-strong bg-canvas px-2 py-1.5 font-mono text-xs text-control dark:border-control-border dark:bg-canvas dark:text-muted"
                                />
                              </div>
                            )}
                            {!rule.profile && rule.hasDnsRule && !rule.invitation && (
                              <button
                                type="button"
                                onClick={() => void createInvitation(rule.alias!)}
                                disabled={isSaving}
                                className="inline-flex items-center gap-2 rounded-[var(--appearance-panel-radius)] border border-accent-soft px-3 py-2 text-sm font-medium text-accent-hover hover:bg-accent-soft disabled:opacity-50 dark:border-accent-soft dark:text-accent-soft-foreground dark:hover:bg-accent-subtle"
                              >
                                <UserPlus className="h-4 w-4" />
                                {t('aliases.promote')}
                              </button>
                            )}
                            {!rule.profile && rule.invitation && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void copyInvitation(rule.alias!)}
                                  disabled={isSaving}
                                  className="inline-flex w-44 items-center justify-center gap-2 whitespace-nowrap rounded-[var(--appearance-panel-radius)] border border-accent-soft px-3 py-2 text-sm font-medium text-accent-hover hover:bg-accent-soft disabled:opacity-50 dark:border-accent-soft dark:text-accent-soft-foreground dark:hover:bg-accent-subtle"
                                >
                                  {copiedInvitationAlias === rule.alias
                                    ? <Check className="h-4 w-4" />
                                    : <Copy className="h-4 w-4" />}
                                  {t(copiedInvitationAlias === rule.alias
                                    ? 'aliases.copiedShort'
                                    : invitationLinks[rule.alias!] ? 'aliases.copyInvitation' : 'aliases.generateInvitation')}
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void revokeInvitation(rule.alias!)}
                                  disabled={isSaving}
                                  className="inline-flex items-center gap-2 rounded-lg border border-red-200 px-3 py-2 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50 dark:border-red-900 dark:text-red-300 dark:hover:bg-red-950/30"
                                >
                                  <XCircle className="h-4 w-4" />
                                  {t('aliases.revokeInvitation')}
                                </button>
                              </>
                            )}
                            <button type="button" onClick={() => beginEdit(rule)} className="rounded-[var(--appearance-panel-radius)] border border-border-strong px-3 py-2 text-sm font-medium text-control hover:bg-control-hover dark:border-control-border dark:text-[var(--appearance-control)] dark:hover:bg-surface-raised">{t('aliases.edit')}</button>
                          </div>
                        )}
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
