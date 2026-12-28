import { useState } from 'react';
import { Copy, PlusCircle } from 'lucide-react';
import { apiRequest } from '../lib/api';
import type { Profile } from '../types';

interface FeaturePostsViewProps {
  profile: Profile | undefined;
  onDraftCreated: () => void;
}

const FEATURE_ANNOUNCEMENTS = [
  {
    id: 'feat_oauth',
    channel: 'X (Twitter) & Facebook',
    title: 'Direct Meta OAuth — zero third-party schedulers',
    body: 'We built NadeeM Studio to publish directly to Facebook Pages and Reels using official Meta OAuth and Graph API v27.0. Page access tokens stay encrypted server-side — never exposed in frontend code, logs, or exports.',
    hashtags: '#NadeeMStudio #MetaGraphAPI #BuildInPublic',
  },
  {
    id: 'feat_dryrun',
    channel: 'X (Twitter) & Facebook',
    title: 'Dry-run first, separate production from publishing',
    body: 'Every post starts in Production, goes through review and approval, and passes a full Dry-Run validation check (MP4 specs, schedule window, duplicate hash, and Page permissions) before it can ever publish live.',
    hashtags: '#CreatorWorkflow #DryRun #ReelsPublishing',
  },
  {
    id: 'feat_metrics',
    channel: 'X (Twitter) & Facebook',
    title: 'Real API metrics only — zero invented numbers',
    body: 'Views, reach, watch time, and engagement inside NadeeM Studio only populate from verified Meta Graph API insights after a post goes live. Until then, metrics stay honestly blank. Plus one-click redacted diagnostics for debugging.',
    hashtags: '#Analytics #Transparency #SocialTools',
  },
];

export function FeaturePostsView({ profile, onDraftCreated }: FeaturePostsViewProps) {
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const handleCopyForX = async (item: (typeof FEATURE_ANNOUNCEMENTS)[number]) => {
    const text = `${item.body}\n\n${item.hashtags}`;
    await navigator.clipboard.writeText(text);
    setCopiedId(item.id);
    setTimeout(() => setCopiedId(null), 1800);
  };

  const handleSendToDrafts = async (item: (typeof FEATURE_ANNOUNCEMENTS)[number]) => {
    if (!profile) return;
    setSendingId(item.id);
    setNotice(null);
    try {
      const form = new FormData();
      form.append('profile_id', profile.id);
      form.append('title', `Feature Post: ${item.title}`);
      form.append('caption', item.body);
      form.append('hashtags', item.hashtags);
      form.append('media_type', 'text');
      await apiRequest('/api/posts', { method: 'POST', body: form });
      setNotice(`Added "${item.title}" to Production Drafts for ${profile.name}.`);
      onDraftCreated();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : 'Failed to create draft.');
    } finally {
      setSendingId(null);
    }
  };

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
          Feature Announcement Posts
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Ready-to-share announcement drafts highlighting what NadeeM Studio ships. Copy directly for X or stage as a Facebook draft in Production.
        </p>
      </div>

      {notice && (
        <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-medium text-blue-900">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-5">
        {FEATURE_ANNOUNCEMENTS.map((item) => (
          <div
            key={item.id}
            className="rounded-xl border border-slate-200 bg-white p-5 flex flex-col justify-between gap-4"
          >
            <div className="space-y-2.5">
              <div className="text-xs text-slate-500">{item.channel}</div>
              <h2 className="text-sm font-semibold text-slate-900 leading-snug">{item.title}</h2>
              <p className="text-sm text-slate-600 leading-relaxed">{item.body}</p>
              <p className="text-xs font-mono text-blue-700">{item.hashtags}</p>
            </div>
            <div className="flex flex-wrap gap-2 pt-3 border-t border-slate-100">
              <button
                type="button"
                onClick={() => void handleCopyForX(item)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                {copiedId === item.id ? 'Copied for X' : 'Copy for X'}
              </button>
              <button
                type="button"
                disabled={!profile || sendingId !== null}
                onClick={() => void handleSendToDrafts(item)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                <PlusCircle className="w-3.5 h-3.5" />
                {sendingId === item.id ? 'Adding...' : 'Send to Drafts'}
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}
