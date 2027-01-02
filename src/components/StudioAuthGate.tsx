import { useState, type FormEvent } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { apiRequest } from '../lib/api';

interface StudioAuthGateProps {
  setupMode: 'env_passcode' | 'claimed_hash' | 'needs_setup';
  onAuthenticated: (token: string) => void;
}

export function StudioAuthGate({ setupMode, onAuthenticated }: StudioAuthGateProps) {
  const isFirstRun = setupMode === 'needs_setup';
  const [passcode, setPasscode] = useState('');
  const [confirmPasscode, setConfirmPasscode] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);

    if (isFirstRun) {
      if (passcode.length < 10) {
        setError('Choose a passcode with at least 10 characters.');
        return;
      }
      if (passcode !== confirmPasscode) {
        setError('Passcodes do not match.');
        return;
      }
    }

    setSubmitting(true);
    try {
      const endpoint = isFirstRun ? '/api/studio-auth/setup' : '/api/studio-auth/login';
      const res = await apiRequest<{ ok: boolean; token: string }>(endpoint, {
        method: 'POST',
        body: JSON.stringify({ passcode }),
      });
      setPasscode('');
      setConfirmPasscode('');
      onAuthenticated(res.token);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex items-center justify-center p-4">
      <div className="w-full max-w-md rounded-xl border border-slate-200 bg-white p-7 space-y-6">
        <div className="flex items-center gap-3">
          <img
            src="/src/assets/images/studio_app_icon_1798416919141.jpg"
            alt="NadeeM Studio"
            className="w-10 h-10 rounded-lg object-cover border border-slate-200"
          />
          <div>
            <h1 className="font-display text-lg font-semibold text-slate-900 leading-tight">
              NadeeM Studio
            </h1>
            <p className="text-xs text-slate-500">Protected Publishing Console</p>
          </div>
        </div>

        <div className="space-y-1">
          {import.meta.env.VITE_STUDIO_HOSTED_PREVIEW === "true" && <p className="text-xs rounded border border-amber-300 bg-amber-50 p-2 text-amber-900">Hosted evaluation only. Read-only Neon draft review; publishing remains in Local Studio.</p>}
          <h2 className="text-base font-semibold text-slate-900">
            {isFirstRun ? 'First-Run Admin Setup' : 'Sign In to Studio'}
          </h2>
          <p className="text-xs text-slate-600 leading-relaxed">
            {isFirstRun
              ? 'STUDIO_ADMIN_PASSCODE is not set in server secrets yet. Claim this preview workspace by setting an admin passcode (hashed with scrypt and locked once saved).'
              : 'Enter your Studio admin passcode to access brand profiles, Meta and YouTube account connections, queue controls, and diagnostics.'}
          </p>
        </div>

        <form onSubmit={handleSubmit} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-slate-700 mb-1.5">
              {isFirstRun ? 'New Admin Passcode (min 10 chars)' : 'Admin Passcode'}
            </label>
            <div className="relative">
              <KeyRound className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="password"
                autoComplete={isFirstRun ? 'new-password' : 'current-password'}
                required
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                placeholder="Enter passcode"
                className="w-full rounded-lg border border-slate-300 pl-9 pr-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          </div>

          {isFirstRun && (
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Confirm Admin Passcode
              </label>
              <input
                type="password"
                autoComplete="new-password"
                required
                value={confirmPasscode}
                onChange={(e) => setConfirmPasscode(e.target.value)}
                placeholder="Re-enter passcode"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>
          )}

          {error && (
            <p
              role="alert"
              className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2"
            >
              {error}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full py-2.5 text-sm font-medium bg-blue-700 hover:bg-blue-800 disabled:opacity-60 text-white rounded-lg transition-colors"
          >
            {submitting
              ? isFirstRun
                ? 'Saving Passcode...'
                : 'Signing In...'
              : isFirstRun
                ? 'Claim & Enter Studio'
                : 'Sign In'}
          </button>
        </form>

        <div className="pt-4 border-t border-slate-100 flex items-start gap-2 text-[11px] text-slate-500 leading-relaxed">
          <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0 mt-0.5" />
          <span>
            Session tokens stay strictly in browser memory (never localStorage). Set{' '}
            <code className="font-mono text-slate-700">STUDIO_ADMIN_PASSCODE</code> in Settings &gt; Secrets before sharing or deploying.
          </span>
        </div>
      </div>
    </div>
  );
}

