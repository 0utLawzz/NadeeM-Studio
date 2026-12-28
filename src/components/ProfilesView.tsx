import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  CheckCircle2,
  ExternalLink,
  KeyRound,
  Link2,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  Unplug,
} from 'lucide-react';
import { apiRequest, isTrustedOAuthOrigin } from '../lib/api';
import { formatDateTime, formatMetric } from '../lib/format';
import type { DiscoveredPage, EnvReadiness, Profile } from '../types';
import { ConnectionStatusLabel } from './StatusText';

interface ProfilesViewProps {
  profiles: Profile[];
  env: EnvReadiness | null;
  onRefresh: () => void;
}

export function ProfilesView({ profiles, env, onRefresh }: ProfilesViewProps) {
  const [selectedId, setSelectedId] = useState<string>(profiles[0]?.id || 'profile_nadeem_says');
  const [newName, setNewName] = useState('');
  const [newHandle, setNewHandle] = useState('');
  const [adding, setAdding] = useState(false);

  const [connecting, setConnecting] = useState(false);
  const [discoveredPages, setDiscoveredPages] = useState<DiscoveredPage[]>([]);
  const [manualToken, setManualToken] = useState('');
  const [expectedPageId, setExpectedPageId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const popupRef = useRef<Window | null>(null);
  const pollTimerRef = useRef<number | null>(null);

  const selected = profiles.find((p) => p.id === selectedId) || profiles[0];

  const stopPolling = () => {
    if (pollTimerRef.current !== null) {
      window.clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  };

  const loadDiscoveredPages = async () => {
    try {
      const res = await apiRequest<{ pages: DiscoveredPage[] }>('/api/auth/pages');
      setDiscoveredPages(res.pages);
      setFeedback({
        type: 'ok',
        text: `Discovered ${res.pages.length} authorized Facebook Page(s). Select the correct Page to store its encrypted token.`,
      });
    } catch (err) {
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to load Facebook Pages.',
      });
    }
  };

  useEffect(() => {
    const handleMessage = (event: MessageEvent) => {
      if (!isTrustedOAuthOrigin(event.origin)) return;
      if (!popupRef.current || event.source !== popupRef.current) return;
      if (event.data?.type === 'OAUTH_AUTH_SUCCESS') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        void loadDiscoveredPages();
      } else if (event.data?.type === 'OAUTH_AUTH_ERROR') {
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        setFeedback({
          type: 'err',
          text: String(event.data?.error || 'Meta OAuth authentication failed.'),
        });
      }
    };
    window.addEventListener('message', handleMessage);
    return () => {
      window.removeEventListener('message', handleMessage);
      stopPolling();
    };
  }, []);

  const handleAddProfile = async (e: FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setBusy('add_profile');
    setFeedback(null);
    try {
      const res = await apiRequest<{ profile: Profile }>('/api/profiles', {
        method: 'POST',
        body: JSON.stringify({ name: newName.trim(), handle: newHandle.trim() }),
      });
      setNewName('');
      setNewHandle('');
      setAdding(false);
      setSelectedId(res.profile.id);
      setFeedback({ type: 'ok', text: `Created brand profile "${res.profile.name}".` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Failed to add profile.' });
    } finally {
      setBusy(null);
    }
  };

  const handleConnectOAuth = async () => {
    if (!selected) return;
    setFeedback(null);
    setConnecting(true);
    try {
      const { url } = await apiRequest<{ url: string }>(
        `/api/auth/url?profileId=${encodeURIComponent(selected.id)}`,
      );
      const popup = window.open(url, 'meta_oauth_popup', 'width=640,height=740');
      if (!popup) {
        setConnecting(false);
        setFeedback({
          type: 'err',
          text: 'Popups were blocked. Allow popups for this site to authorize Facebook via Meta OAuth.',
        });
        return;
      }
      popupRef.current = popup;
      stopPolling();
      pollTimerRef.current = window.setInterval(async () => {
        if (!popup.closed) return;
        stopPolling();
        popupRef.current = null;
        setConnecting(false);
        try {
          const st = await apiRequest<{ connected: boolean }>('/api/auth/status');
          if (st.connected) {
            await loadDiscoveredPages();
          }
        } catch {
          // Ignore transient check errors after user closed popup manually
        }
      }, 500);
    } catch (err) {
      setConnecting(false);
      setFeedback({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to start Meta OAuth.',
      });
    }
  };

  const handleSelectDiscoveredPage = async (pageId: string) => {
    if (!selected) return;
    setBusy(`select_${pageId}`);
    setFeedback(null);
    try {
      const res = await apiRequest<{ profile: Profile }>('/api/auth/select-page', {
        method: 'POST',
        body: JSON.stringify({ profileId: selected.id, pageId }),
      });
      setDiscoveredPages([]);
      setFeedback({
        type: 'ok',
        text: `Connected "${res.profile.page_name || res.profile.name}" and encrypted its Page token server-side.`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Page selection failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleManualTokenSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!selected || !manualToken.trim()) return;
    setBusy('manual');
    setFeedback(null);
    try {
      const res = await apiRequest<{ profile: Profile }>(`/api/profiles/${selected.id}/manual-token`, {
        method: 'POST',
        body: JSON.stringify({
          page_token: manualToken.trim(),
          expected_page_id: expectedPageId.trim() || undefined,
        }),
      });
      setManualToken('');
      setExpectedPageId('');
      setFeedback({
        type: 'ok',
        text: `Verified and encrypted Page token for "${res.profile.page_name || res.profile.name}" (ending ****${res.profile.token_last_4}).`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Manual token rejected.' });
    } finally {
      setBusy(null);
    }
  };

  const handleVerifyStored = async () => {
    if (!selected) return;
    setBusy('verify');
    setFeedback(null);
    try {
      const res = await apiRequest<{ profile: Profile }>(`/api/profiles/${selected.id}/verify`, {
        method: 'POST',
      });
      setFeedback({
        type: 'ok',
        text: `Live Graph API check passed for "${res.profile.page_name || res.profile.name}".`,
      });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Verification failed.' });
      onRefresh();
    } finally {
      setBusy(null);
    }
  };

  const handleDisconnect = async () => {
    if (!selected) return;
    setBusy('disconnect');
    setFeedback(null);
    try {
      await apiRequest(`/api/profiles/${selected.id}/token`, { method: 'DELETE' });
      setFeedback({ type: 'ok', text: `Disconnected and wiped stored Page token for "${selected.name}".` });
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Disconnect failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleDeleteProfile = async (id: string) => {
    setBusy('delete_profile');
    try {
      await apiRequest(`/api/profiles/${id}`, { method: 'DELETE' });
      setSelectedId(profiles[0]?.id || 'profile_nadeem_says');
      onRefresh();
    } catch (err) {
      setFeedback({ type: 'err', text: err instanceof Error ? err.message : 'Could not delete profile.' });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
            Profiles &amp; Meta Connections
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Connect Facebook Pages using official Meta OAuth or a verified manual Page token. Credentials are encrypted server-side and never returned to the browser.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setAdding((v) => !v)}
          className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
        >
          <Plus className="w-3.5 h-3.5" />
          Add Brand Profile
        </button>
      </div>

      {adding && (
        <form
          onSubmit={handleAddProfile}
          className="rounded-xl border border-slate-200 bg-white p-5 grid grid-cols-1 sm:grid-cols-3 gap-4 items-end"
        >
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Brand Name</label>
            <input
              type="text"
              required
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="e.g., Studio Lab"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1">Handle (optional)</label>
            <input
              type="text"
              value={newHandle}
              onChange={(e) => setNewHandle(e.target.value)}
              placeholder="@studiolab"
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            />
          </div>
          <div className="flex gap-2">
            <button
              type="submit"
              disabled={busy !== null}
              className="px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 whitespace-nowrap"
            >
              Create Profile
            </button>
            <button
              type="button"
              onClick={() => setAdding(false)}
              className="px-3 py-2 text-xs font-medium text-slate-600 hover:bg-slate-100 rounded-lg whitespace-nowrap"
            >
              Cancel
            </button>
          </div>
        </form>
      )}

      {feedback && (
        <div
          role="alert"
          className={`rounded-lg border px-4 py-3 text-sm ${
            feedback.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
              : 'border-red-200 bg-red-50 text-red-800'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-4 space-y-2">
          {profiles.map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => setSelectedId(p.id)}
              className={`w-full text-left p-4 rounded-xl border transition-colors flex items-center gap-3 ${
                selected?.id === p.id
                  ? 'border-blue-600 bg-white'
                  : 'border-slate-200 bg-white hover:border-slate-300'
              }`}
            >
              {p.avatar_url ? (
                <img
                  src={p.avatar_url}
                  alt={p.name}
                  referrerPolicy="no-referrer"
                  className="w-10 h-10 rounded-full object-cover border border-slate-200 shrink-0"
                />
              ) : (
                <div className="w-10 h-10 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center shrink-0">
                  {p.name.slice(0, 2).toUpperCase()}
                </div>
              )}
              <div className="min-w-0 flex-1">
                <div className="text-sm font-semibold text-slate-900 truncate">{p.name}</div>
                <div className="text-xs text-slate-500 truncate mt-0.5">
                  {p.handle || 'Facebook Page'} · {p.page_id || 'Unlinked'}
                </div>
                <div className="mt-1">
                  <ConnectionStatusLabel status={p.connection_status} />
                </div>
              </div>
            </button>
          ))}
        </div>

        {selected && (
          <div className="lg:col-span-8 space-y-6">
            <div className="rounded-xl border border-slate-200 bg-white p-6 space-y-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="flex items-center gap-3.5">
                  {selected.avatar_url ? (
                    <img
                      src={selected.avatar_url}
                      alt={selected.name}
                      referrerPolicy="no-referrer"
                      className="w-12 h-12 rounded-full object-cover border border-slate-200"
                    />
                  ) : (
                    <div className="w-12 h-12 rounded-full bg-slate-900 text-white text-sm font-semibold flex items-center justify-center">
                      {selected.name.slice(0, 2).toUpperCase()}
                    </div>
                  )}
                  <div>
                    <h2 className="text-lg font-semibold text-slate-900">{selected.name}</h2>
                    <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2 mt-0.5">
                      <span>{selected.page_category || 'Facebook Page'}</span>
                      <span aria-hidden="true">·</span>
                      <ConnectionStatusLabel status={selected.connection_status} />
                      {selected.page_link && (
                        <>
                          <span aria-hidden="true">·</span>
                          <a
                            href={selected.page_link}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 text-blue-700 hover:underline"
                          >
                            View Page <ExternalLink className="w-3 h-3" />
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                </div>

                {!selected.is_default && (
                  <button
                    type="button"
                    onClick={() => handleDeleteProfile(selected.id)}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 hover:underline"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Remove Profile
                  </button>
                )}
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-4 gap-4 py-4 border-y border-slate-200 text-xs">
                <div>
                  <div className="text-slate-500">Page ID</div>
                  <div className="font-mono tabular-nums text-slate-900 font-medium mt-1">
                    {selected.page_id || '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Stored Token</div>
                  <div className="font-mono tabular-nums text-slate-900 font-medium mt-1">
                    {selected.has_token ? `****${selected.token_last_4} (${selected.token_source})` : 'None'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Token Expiry</div>
                  <div className="font-mono tabular-nums text-slate-900 font-medium mt-1">
                    {selected.has_token
                      ? selected.token_expires_at
                        ? formatDateTime(selected.token_expires_at)
                        : 'Non-expiring / unknown'
                      : '—'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-500">Followers (API)</div>
                  <div className="font-mono tabular-nums text-slate-900 font-medium mt-1">
                    {formatMetric(selected.followers_count)}
                  </div>
                </div>
              </div>

              {selected.last_error && (
                <div className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900 flex items-start gap-2">
                  <ShieldAlert className="w-4 h-4 mt-0.5 shrink-0" />
                  <span>{selected.last_error}</span>
                </div>
              )}

              {selected.token_scopes.length > 0 && (
                <div>
                  <div className="text-xs font-medium text-slate-600 mb-1">Verified Scopes</div>
                  <p className="text-xs font-mono text-slate-700 leading-relaxed">
                    {selected.token_scopes.join(' · ')}
                  </p>
                </div>
              )}

              <div className="flex flex-wrap gap-2.5">
                <button
                  type="button"
                  onClick={handleConnectOAuth}
                  disabled={connecting || busy !== null}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 disabled:opacity-60 whitespace-nowrap"
                >
                  <Link2 className="w-3.5 h-3.5" />
                  {connecting ? 'Waiting for Meta...' : 'Connect Facebook (OAuth)'}
                </button>
                <button
                  type="button"
                  onClick={handleVerifyStored}
                  disabled={!selected.has_token || busy !== null}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                >
                  <RefreshCw className="w-3.5 h-3.5" />
                  {busy === 'verify' ? 'Verifying...' : 'Verify Connection'}
                </button>
                {selected.has_token && (
                  <button
                    type="button"
                    onClick={handleDisconnect}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium text-red-700 border border-red-200 rounded-lg hover:bg-red-50 whitespace-nowrap"
                  >
                    <Unplug className="w-3.5 h-3.5" />
                    Disconnect
                  </button>
                )}
              </div>

              {env && (!env.meta_app_id_set || !env.meta_app_secret_set) && (
                <p className="text-xs text-slate-600">
                  OAuth requires <code className="font-mono text-slate-900">META_APP_ID</code> and{' '}
                  <code className="font-mono text-slate-900">META_APP_SECRET</code> in Settings &gt; Secrets. See Setup Guide for exact callback URLs, or use the manual Page token fallback below.
                </p>
              )}

              {discoveredPages.length > 0 && (
                <div className="pt-4 border-t border-slate-200 space-y-2.5">
                  <div className="text-xs font-semibold text-slate-900">
                    Authorized Facebook Pages ({discoveredPages.length})
                  </div>
                  <div className="divide-y divide-slate-200 border border-slate-200 rounded-lg overflow-hidden">
                    {discoveredPages.map((pg) => (
                      <div key={pg.id} className="p-3.5 flex items-center justify-between gap-4 bg-white">
                        <div className="min-w-0">
                          <div className="text-sm font-semibold text-slate-900 truncate">{pg.name}</div>
                          <div className="text-xs text-slate-500 font-mono">
                            ID {pg.id} · {pg.category || 'Page'} ·{' '}
                            {pg.can_publish ? 'Can publish' : 'Missing CREATE_CONTENT'}
                          </div>
                        </div>
                        <button
                          type="button"
                          disabled={busy !== null}
                          onClick={() => handleSelectDiscoveredPage(pg.id)}
                          className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap shrink-0"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          {busy === `select_${pg.id}` ? 'Linking...' : 'Select Page'}
                        </button>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>

            {/* Manual Page Token Fallback */}
            <form
              onSubmit={handleManualTokenSubmit}
              className="rounded-xl border border-slate-200 bg-white p-6 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <KeyRound className="w-4 h-4 text-slate-500" />
                  Manual Page Access Token Fallback
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  Paste a Page Access Token from Meta Graph API Explorer or System User. It is immediately validated against Meta Graph API, encrypted with AES-256-GCM, and cleared from the input.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Page Access Token
                  </label>
                  <input
                    type="password"
                    autoComplete="off"
                    value={manualToken}
                    onChange={(e) => setManualToken(e.target.value)}
                    placeholder="Paste token (never saved in browser storage)"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Expected Page ID (optional)
                  </label>
                  <input
                    type="text"
                    value={expectedPageId}
                    onChange={(e) => setExpectedPageId(e.target.value)}
                    placeholder="e.g., 1029384756"
                    className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono"
                  />
                </div>
              </div>
              <div className="flex items-center justify-between gap-3">
                <span className="text-xs text-slate-500">
                  {env?.token_encryption_key_persistent
                    ? 'Persistent TOKEN_ENCRYPTION_KEY active.'
                    : 'Set TOKEN_ENCRYPTION_KEY in Secrets so tokens persist across server restarts.'}
                </span>
                <button
                  type="submit"
                  disabled={!manualToken.trim() || busy !== null}
                  className="px-4 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
                >
                  {busy === 'manual' ? 'Validating...' : 'Validate & Store Token'}
                </button>
              </div>
            </form>
          </div>
        )}
      </div>
    </div>
  );
}
