'use client';

import { useState, useEffect } from 'react';
import Header from '@/components/Header';
import { useLocale, useTranslations } from 'next-intl';
import { CheckCircle, XCircle, Clock } from 'lucide-react';


const APEX_DOMAIN = process.env.NEXT_PUBLIC_APEX_DOMAIN || 'example.com';

interface WebhookLog {
  id: string;
  from: string;
  to: string;
  envelope_recipients: string[];
  owner_email: string | null;
  webhook_endpoint: string | null;
  subject: string;
  received_at: string;
  body_preview: string;
}

export default function WebhookMonitorPage() {
  const t = useTranslations('Dashboard');
  const locale = useLocale();
  const [logs, setLogs] = useState<WebhookLog[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fetchLogs = async (showRefreshing = false) => {
    if (showRefreshing) setIsRefreshing(true);
    else setIsLoading(true);
    setError(null);

    try {
      const response = await fetch('/api/webhooks/incomingMail?limit=20');
      const data = await response.json();
      
      if (data.success) {
        setLogs(data.webhooks);
      } else {
        console.error('Failed to fetch webhook logs:', data.error);
        setError(data.error === 'Unauthorized'
          ? t('monitor.unauthorized')
          : data.error === 'Forbidden: Admin access required'
            ? t('monitor.adminRequired')
            : t('monitor.fetchError'));
      }
    } catch (err) {
      setError(t('monitor.connectionError'));
      console.error('Error fetching logs:', err);
    } finally {
      setIsLoading(false);
      setIsRefreshing(false);
    }
  };

  useEffect(() => {
    fetchLogs();
  }, []);

  if (isLoading) {
    return (
      <div className="flex flex-col h-full">
        <Header title={t('monitor.title')} />
        <div className="flex-1 flex items-center justify-center">
          <div className="text-subtle">{t('monitor.loading')}</div>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      <Header 
        title={t('monitor.title')}
        onRefresh={() => fetchLogs(true)} 
        isRefreshing={isRefreshing}
      />
      
      <div className="flex-1 overflow-auto p-4 sm:p-6 lg:p-8 bg-canvas">
        <div className="max-w-5xl mx-auto">

          {/* Error Message */}
          {error && (
            <div className="bg-red-50 dark:bg-red-900/20 border border-red-200 dark:border-red-800 rounded-[var(--appearance-panel-radius)] p-4 mb-6">
              <div className="flex items-center gap-2 text-red-700 dark:text-red-400">
                <XCircle className="w-5 h-5 shrink-0" />
                <p className="text-sm">{error}</p>
              </div>
            </div>
          )}

          {/* Webhook Logs */}
          {logs.length === 0 ? (
            <div className="bg-surface rounded-[var(--appearance-panel-radius)] shadow-sm [html:not([data-appearance=default])_&]:shadow-none border border-border p-12 text-center">
              <Clock className="w-16 h-16 mx-auto mb-4 text-dim" />
              <h3 className="text-lg appearance-heading text-foreground mb-2">{t('monitor.empty')}</h3>
              <p className="text-muted dark:text-subtle mb-4">
                {t('monitor.emptyHint', {address: `alias@${APEX_DOMAIN}`})}
              </p>
              <button
                onClick={() => fetchLogs(true)}
                className="px-4 py-2 text-sm font-medium text-action dark:text-accent-strong hover:bg-accent-soft dark:hover:bg-accent-subtle rounded-lg transition-colors"
              >
                {t('monitor.refreshNow')}
              </button>
            </div>
          ) : (
            <div className="bg-surface rounded-[var(--appearance-panel-radius)] shadow-sm [html:not([data-appearance=default])_&]:shadow-none border border-border overflow-hidden">
              <div className="px-6 py-4 border-b border-border bg-canvas">
                <h3 className="font-semibold text-foreground">
                  {t('monitor.recentDeliveries', {count: logs.length})}
                </h3>
              </div>
              
              <div className="divide-y divide-border">
                {logs.map((log) => (
                  <div key={log.id} className="p-6 hover:bg-control-hover dark:hover:bg-surface-raised transition-colors">
                    <div className="flex items-start gap-4">
                      <div className="mt-1">
                        <CheckCircle className="w-5 h-5 text-green-600 dark:text-green-500" />
                      </div>
                      
                      <div className="flex-1 min-w-0">
                        <div className="flex items-center justify-between gap-2 mb-2">
                          <h4 className="font-semibold text-foreground truncate">
                            {log.subject}
                          </h4>
                          <span className="text-xs text-subtle whitespace-nowrap">
                            {new Date(log.received_at).toLocaleString(locale)}
                          </span>
                        </div>
                        
                        <div className="space-y-1 text-sm mb-2">
                          <p className="text-control dark:text-muted">
                            <span className="font-medium">{t('monitor.from')}</span> {log.from}
                          </p>
                          <p className="text-control dark:text-muted">
                            <span className="font-medium">{t('monitor.to')}</span> {log.to}
                          </p>
                          <p className="text-control dark:text-muted">
                            <span className="font-medium">Mailbox owner:</span> {log.owner_email || 'Unknown'}
                          </p>
                          <p className="text-control dark:text-muted break-all">
                            <span className="font-medium">Webhook endpoint:</span> {log.webhook_endpoint || 'Unknown'}
                          </p>
                          <p className="text-control dark:text-muted">
                            <span className="font-medium">Envelope Recipients:</span> {log.envelope_recipients.join(', ') || 'None'}
                          </p>
                        </div>
                        
                        <p className="text-sm text-muted dark:text-subtle truncate">
                          {log.body_preview}
                        </p>
                        
                        <p className="text-xs text-dim mt-2">
                          {t('monitor.id', {id: log.id})}
                        </p>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Testing Instructions */}
          <div className="mt-6 bg-canvas dark:bg-surface border border-border rounded-[var(--appearance-panel-radius)] p-4">
            <h4 className="font-semibold text-foreground mb-2">{t('monitor.testing')}</h4>
            <ol className="text-sm text-control dark:text-muted space-y-1 list-decimal list-inside">
              <li>{t.rich('monitor.testSend', {
                strong: (chunks) => <strong>{chunks}</strong>,
                address: `alias@${APEX_DOMAIN}`,
              })}</li>
              <li>{t('monitor.testWait')}</li>
              <li>{t('monitor.testRefresh')}</li>
              <li>{t('monitor.testResult')}</li>
            </ol>
            <p className="text-xs text-muted dark:text-subtle mt-2">
              {t('monitor.testTroubleshoot')}
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
