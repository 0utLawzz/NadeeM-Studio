import { useEffect, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  Download,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
} from 'lucide-react';
import { apiRequest, downloadDiagnosticsReport } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { ActivityLog, SetupChecklist, StudioSettings } from '../types';

interface SetupAndDiagnosticsViewProps {
  onSettingsChanged: () => void;
}

const DEV_CALLBACK_URL =
  'https://ais-dev-2zl2e5wefkfl5zhfaxdd5u-149498834315.asia-southeast1.run.app/auth/callback';
const SHARED_CALLBACK_URL =
  'https://ais-pre-2zl2e5wefkfl5zhfaxdd5u-149498834315.asia-southeast1.run.app/auth/callback';

export function SetupAndDiagnosticsView({ onSettingsChanged }: SetupAndDiagnosticsViewProps) {
  const [tab, setTab] = useState<'setup' | 'diagnostics'>('setup');
  const [checklist, setChecklist] = useState<SetupChecklist | null>(null);
  const [settings, setSettings] = useState<StudioSettings | null>(null);
  const [logs, setLogs] = useState<ActivityLog[]>([]);
  const [logLevel, setLogLevel] = useState<'all' | 'info' | 'warn' | 'error'>('all');
  const [copied, setCopied] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [checkingCreds, setCheckingCreds] = useState(false);
  const [credResult, setCredResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const loadAll = async () => {
    const [chk, setRes, logRes] = await Promise.all([
      apiRequest<SetupChecklist>('/api/setup/checklist'),
      apiRequest<{ settings: StudioSettings }>('/api/settings'),
      apiRequest<{ logs: ActivityLog[] }>(
        logLevel === 'all' ? '/api/logs' : `/api/logs?level=${logLevel}`,
      ),
    ]);
    setChecklist(chk);
    setSettings(setRes.settings);
    setLogs(logRes.logs);
  };

  useEffect(() => {
    void loadAll();
  }, [logLevel]);

  const copyText = async (key: string, value: string) => {
    await navigator.clipboard.writeText(value);
    setCopied(key);
    setTimeout(() => setCopied(null), 1800);
  };

  const handleToggleDryRun = async () => {
    if (!settings) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await apiRequest<{ settings: StudioSettings }>('/api/settings', {
        method: 'PATCH',
        body: JSON.stringify({ dry_run_mode: !settings.dry_run_mode }),
      });
      setSettings(res.settings);
      setFeedback(
        res.settings.dry_run_mode
          ? 'Dry-Run Mode enabled. Public publishing is locked.'
          : 'Dry-Run Mode disabled. Live publishing still requires verified Page status and per-post confirmation.',
      );
      onSettingsChanged();
      await loadAll();
    } catch (err) {
      setFeedback(err instanceof Error ? err.message : 'Failed to update setting.');
    } finally {
      setBusy(false);
    }
  };

  const handleCheckAppCredentials = async () => {
    setCheckingCreds(true);
    setCredResult(null);
    try {
      const res = await apiRequest<{
        ok: boolean;
        apiVersion: string;
        appName: string | null;
      }>('/api/meta/check-app-credentials', { method: 'POST' });
      setCredResult({
        ok: true,
        message: `Meta Graph API ${res.apiVersion} accepted your app credentials${
          res.appName ? ` (App: ${res.appName})` : ''
        }. Next: connect your Facebook Page in Profiles.`,
      });
      await loadAll();
    } catch (err) {
      setCredResult({
        ok: false,
        message: err instanceof Error ? err.message : 'Meta rejected the configured app credentials.',
      });
      await loadAll();
    } finally {
      setCheckingCreds(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
            Setup &amp; Diagnostics
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Official Meta Developer App configuration, dry-run safeguard controls, redacted activity logs, and downloadable diagnostics.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
          <button
            type="button"
            onClick={() => setTab('setup')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === 'setup' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Meta Setup Guide
          </button>
          <button
            type="button"
            onClick={() => setTab('diagnostics')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              tab === 'diagnostics' ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Logs &amp; Diagnostics
          </button>
        </div>
      </div>

      {feedback && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-medium text-blue-900">
          {feedback}
        </div>
      )}

      {tab === 'setup' && checklist && settings && (
        <div className="space-y-6">
          {/* Publishing Safety Mode */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 flex flex-wrap items-center justify-between gap-4">
            <div className="max-w-2xl">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                {settings.dry_run_mode ? (
                  <ShieldCheck className="w-4 h-4 text-emerald-700" />
                ) : (
                  <ShieldAlert className="w-4 h-4 text-amber-700" />
                )}
                {checklist.env.dry_run_env_locked
                  ? 'Dry-Run Hard Lock Active (DRY_RUN_MODE=true)'
                  : settings.dry_run_mode
                    ? 'Dry-Run Test Mode is ON (Recommended)'
                    : 'Dry-Run Test Mode is OFF (Confirmed Live Enabled)'}
              </div>
              <p className="text-xs text-slate-600 mt-1">
                {checklist.env.dry_run_env_locked
                  ? 'Server environment variable DRY_RUN_MODE=true enforces a hard publishing lock. Public Facebook publishing cannot be enabled from the UI until that variable is intentionally changed.'
                  : 'When ON, every queue run validates payload, media, schedule window, duplicate hash, and connection state without publishing publicly to Facebook.'}
              </p>
            </div>
            <button
              type="button"
              disabled={busy || Boolean(checklist.env.dry_run_env_locked)}
              onClick={handleToggleDryRun}
              className={`px-4 py-2 text-xs font-medium rounded-lg whitespace-nowrap transition-colors disabled:opacity-50 ${
                settings.dry_run_mode
                  ? 'border border-slate-300 text-slate-800 hover:bg-slate-50'
                  : 'bg-slate-900 text-white hover:bg-slate-800'
              }`}
            >
              {checklist.env.dry_run_env_locked
                ? 'Locked by Environment'
                : settings.dry_run_mode
                  ? 'Switch to Live-Confirm Mode'
                  : 'Re-enable Dry-Run Mode'}
            </button>
          </div>

          {/* Cloud Infrastructure Readiness */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-[11px] text-slate-500">Database Backend</div>
              <div className="text-sm font-semibold text-slate-900 mt-1">
                {checklist.env.postgres_configured ? 'PostgreSQL Ready' : 'SQLite (Local / Preview)'}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {checklist.env.postgres_configured
                  ? 'DATABASE_URL detected.'
                  : 'Set DATABASE_URL (Neon/Supabase) before Vercel deploy.'}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-[11px] text-slate-500">Media Object Storage</div>
              <div className="text-sm font-semibold text-slate-900 mt-1">
                {checklist.env.blob_storage_configured ? 'Vercel Blob Active' : 'Local Disk (Dev)'}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {checklist.env.blob_storage_configured
                  ? 'BLOB_READ_WRITE_TOKEN detected.'
                  : 'Set BLOB_READ_WRITE_TOKEN for persistent MP4/image uploads.'}
              </p>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-4">
              <div className="text-[11px] text-slate-500">Durable Cron Secret</div>
              <div className="text-sm font-semibold text-slate-900 mt-1">
                {checklist.env.cron_secret_set ? 'Configured' : 'Not Set'}
              </div>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Protects <code className="font-mono">/api/cron/publish</code>.
              </p>
            </div>
          </div>

          {/* Exact OAuth Callback URLs */}
          <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-4">
            <div>
              <h2 className="text-sm font-semibold text-slate-900">
                Exact Meta OAuth Redirect URIs
              </h2>
              <p className="text-xs text-slate-600 mt-1">
                Add both URLs under Meta Developer App → Facebook Login → Settings → Valid OAuth Redirect URIs.
              </p>
            </div>
            <div className="space-y-2.5">
              {[
                { key: 'dev', label: 'Development Callback URL', url: DEV_CALLBACK_URL },
                { key: 'shared', label: 'Shared / Deployed Callback URL', url: SHARED_CALLBACK_URL },
              ].map((item) => (
                <div
                  key={item.key}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 bg-slate-50 px-3.5 py-2.5"
                >
                  <div className="min-w-0">
                    <div className="text-[11px] font-medium text-slate-500">{item.label}</div>
                    <code className="text-xs font-mono text-slate-900 break-all">{item.url}</code>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(item.key, item.url)}
                    className="inline-flex items-center gap-1.5 px-2.5 py-1.5 text-xs font-medium border border-slate-300 bg-white text-slate-700 rounded-md hover:bg-slate-50 whitespace-nowrap"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    {copied === item.key ? 'Copied' : 'Copy'}
                  </button>
                </div>
              ))}
            </div>
          </div>

          {/* Environment Variable Readiness (booleans only) */}
          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="px-6 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-slate-900">
                  Server Environment Readiness
                </h2>
                <p className="text-xs text-slate-500 mt-0.5">
                  Values stay strictly server-side in Settings &gt; Secrets. Only boolean readiness is reported here.
                </p>
              </div>
              <button
                type="button"
                disabled={checkingCreds || !checklist.env.meta_app_id_set || !checklist.env.meta_app_secret_set}
                onClick={handleCheckAppCredentials}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${checkingCreds ? 'animate-spin' : ''}`} />
                {checkingCreds ? 'Checking Meta API...' : 'Verify App Credentials'}
              </button>
            </div>
            {credResult && (
              <div
                role="alert"
                className={`px-6 py-3 border-b text-xs font-medium ${
                  credResult.ok
                    ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                    : 'border-red-200 bg-red-50 text-red-800'
                }`}
              >
                {credResult.message}
              </div>
            )}
            <div className="divide-y divide-slate-100">
              {checklist.required_env_vars.map((v) => (
                <div key={v.name} className="px-6 py-3 flex items-center justify-between gap-4">
                  <div className="min-w-0">
                    <code className="text-xs font-mono font-semibold text-slate-900">{v.name}</code>
                    <p className="text-xs text-slate-500 mt-0.5">{v.description}</p>
                  </div>
                  <span
                    className={`inline-flex items-center gap-1.5 text-xs font-medium whitespace-nowrap ${
                      v.configured ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {v.configured ? (
                      <>
                        <CheckCircle2 className="w-3.5 h-3.5" /> Configured
                      </>
                    ) : (
                      <>
                        <ShieldAlert className="w-3.5 h-3.5" /> Not Set
                      </>
                    )}
                  </span>
                </div>
              ))}
            </div>
          </div>

          {/* Manual Authorization Steps & Endpoints */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Manual Steps Requiring Your Authorization
              </h2>
              <ol className="space-y-2 text-xs text-slate-700 list-decimal list-inside leading-relaxed">
                {checklist.manual_steps.map((step, i) => (
                  <li key={i}>{step}</li>
                ))}
              </ol>
              <div className="pt-2 border-t border-slate-100 text-xs text-slate-600">
                Required Meta permissions:{' '}
                <code className="font-mono text-slate-900">
                  {checklist.required_permissions.join(', ')}
                </code>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-3">
              <h2 className="text-sm font-semibold text-slate-900">
                Official Meta Graph API Endpoints ({checklist.env.meta_graph_api_version})
              </h2>
              <div className="space-y-2">
                {Object.entries(checklist.endpoints).map(([label, endpoint]) => (
                  <div key={label} className="text-xs">
                    <div className="text-slate-500 capitalize">{label.replace(/_/g, ' ')}</div>
                    <code className="font-mono text-[11px] text-slate-800 break-all">
                      {endpoint}
                    </code>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {tab === 'diagnostics' && (
        <div className="space-y-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg">
              {(['all', 'info', 'warn', 'error'] as const).map((lvl) => (
                <button
                  key={lvl}
                  type="button"
                  onClick={() => setLogLevel(lvl)}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md capitalize transition-colors ${
                    logLevel === lvl ? 'bg-white text-slate-900 shadow-xs' : 'text-slate-600'
                  }`}
                >
                  {lvl}
                </button>
              ))}
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void loadAll()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 bg-white text-slate-700 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <RefreshCw className="w-3.5 h-3.5" />
                Refresh
              </button>
              <button
                type="button"
                onClick={() => {
                  void downloadDiagnosticsReport().catch((err) => {
                    setFeedback(err instanceof Error ? err.message : 'Diagnostics export failed.');
                  });
                }}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
              >
                <Download className="w-3.5 h-3.5" />
                Download Redacted Diagnostics
              </button>
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                    <th className="py-2.5 px-4 whitespace-nowrap">Timestamp</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Level</th>
                    <th className="py-2.5 px-4 whitespace-nowrap">Category</th>
                    <th className="py-2.5 px-4">Message (Redacted)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-xs">
                  {logs.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-8 text-center text-slate-500">
                        No activity logs match this filter.
                      </td>
                    </tr>
                  ) : (
                    logs.map((log) => (
                      <tr key={log.id} className="hover:bg-slate-50/70">
                        <td className="py-2.5 px-4 font-mono tabular-nums text-slate-500 whitespace-nowrap">
                          {formatDateTime(log.created_at)}
                        </td>
                        <td className="py-2.5 px-4 font-medium whitespace-nowrap">
                          <span
                            className={
                              log.level === 'error'
                                ? 'text-red-700'
                                : log.level === 'warn'
                                  ? 'text-amber-700'
                                  : 'text-slate-700'
                            }
                          >
                            {log.level}
                          </span>
                        </td>
                        <td className="py-2.5 px-4 font-mono text-slate-600 whitespace-nowrap">
                          {log.category}
                        </td>
                        <td className="py-2.5 px-4 text-slate-800">{log.message}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
