import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  CalendarClock,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  RefreshCw,
  Send,
  ShieldCheck,
  Trash2,
  X,
} from 'lucide-react';
import { apiRequest } from '../lib/api';
import {
  formatBytes,
  formatDateTime,
  formatMetric,
  formatWatchTime,
  toLocalDateTimeInput,
} from '../lib/format';
import type { Post, Profile, PublishAttempt } from '../types';
import { PostPreviewCard } from './PostPreviewCard';
import { PostStatusLabel } from './StatusText';

interface PostDetailModalProps {
  postId: string | null;
  profiles: Profile[];
  dryRunMode: boolean;
  onClose: () => void;
  onChanged: () => void;
}

interface DryRunCheck {
  name: string;
  ok: boolean;
  detail: string;
}

export function PostDetailModal({
  postId,
  profiles,
  dryRunMode,
  onClose,
  onChanged,
}: PostDetailModalProps) {
  const [post, setPost] = useState<Post | null>(null);
  const [attempts, setAttempts] = useState<PublishAttempt[]>([]);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [checks, setChecks] = useState<DryRunCheck[] | null>(null);
  const [scheduleInput, setScheduleInput] = useState('');
  const [confirmLive, setConfirmLive] = useState(false);
  const [editCaption, setEditCaption] = useState('');
  const [editHashtags, setEditHashtags] = useState('');
  const [editTitle, setEditTitle] = useState('');

  const load = async (id: string) => {
    setLoading(true);
    setMessage(null);
    try {
      const data = await apiRequest<{ post: Post; attempts: PublishAttempt[] }>(`/api/posts/${id}`);
      setPost(data.post);
      setAttempts(data.attempts);
      setScheduleInput(toLocalDateTimeInput(data.post.scheduled_for));
      setEditTitle(data.post.title);
      setEditCaption(data.post.caption);
      setEditHashtags(data.post.hashtags);
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Failed to load post.' });
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    setChecks(null);
    setConfirmLive(false);
    if (postId) {
      void load(postId);
    } else {
      setPost(null);
      setAttempts([]);
    }
  }, [postId]);

  if (!postId) return null;

  const profile = post ? profiles.find((p) => p.id === post.profile_id) : undefined;
  const isEditable = Boolean(post && post.status !== 'published' && post.status !== 'publishing');
  const canLivePublish = Boolean(
    post &&
      !dryRunMode &&
      post.stage === 'publishing' &&
      post.status !== 'published' &&
      profile?.connection_status === 'verified',
  );

  const runAction = async (label: string, fn: () => Promise<void>) => {
    setBusy(label);
    setMessage(null);
    try {
      await fn();
      onChanged();
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : 'Action failed.' });
    } finally {
      setBusy(null);
    }
  };

  const handleSaveEdits = () =>
    runAction('save', async () => {
      if (!post) return;
      const res = await apiRequest<{ post: Post }>(`/api/posts/${post.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          title: editTitle.trim(),
          caption: editCaption,
          hashtags: editHashtags,
          scheduled_for: scheduleInput ? new Date(scheduleInput).toISOString() : null,
        }),
      });
      setPost(res.post);
      setMessage({ type: 'ok', text: 'Draft changes saved.' });
    });

  const handleTransition = (action: string) =>
    runAction(action, async () => {
      if (!post) return;
      const res = await apiRequest<{ post: Post }>(`/api/posts/${post.id}/transition`, {
        method: 'POST',
        body: JSON.stringify({
          action,
          scheduled_for: scheduleInput ? new Date(scheduleInput).toISOString() : undefined,
        }),
      });
      setPost(res.post);
      setMessage({
        type: 'ok',
        text:
          action === 'approve_to_queue'
            ? 'Approved and moved into the Publishing Queue.'
            : action === 'schedule'
              ? 'Post scheduled in Publishing Queue.'
              : action === 'submit_for_review'
                ? 'Submitted for review.'
                : 'Returned to Production drafts.',
      });
      await load(post.id);
    });

  const handlePublish = (mode: 'dry_run' | 'live') =>
    runAction(mode, async () => {
      if (!post) return;
      const res = await apiRequest<{
        ok: boolean;
        message: string;
        checks?: DryRunCheck[];
        post: Post;
      }>(`/api/posts/${post.id}/publish`, {
        method: 'POST',
        body: JSON.stringify({
          mode,
          confirm_live_publish: mode === 'live' ? confirmLive : false,
        }),
      });
      setPost(res.post);
      if (res.checks) setChecks(res.checks);
      setConfirmLive(false);
      setMessage({ type: res.ok ? 'ok' : 'err', text: res.message });
      await load(post.id);
    });

  const handleSyncMetrics = () =>
    runAction('metrics', async () => {
      if (!post) return;
      const res = await apiRequest<{ post: Post; notes: string[] }>(
        `/api/posts/${post.id}/sync-metrics`,
        { method: 'POST' },
      );
      setPost(res.post);
      setMessage({
        type: res.notes.length > 0 ? 'err' : 'ok',
        text:
          res.notes.length > 0
            ? `Synced partial metrics from Meta: ${res.notes.join(' · ')}`
            : 'Synced live metrics from Meta Graph API.',
      });
    });

  const handleCheckReelStatus = () =>
    runAction('reel_status', async () => {
      if (!post) return;
      const res = await apiRequest<{
        post: Post;
        reel_status: { videoPhase: string; publishingPhase: string | null };
      }>(`/api/posts/${post.id}/check-reel-status`, { method: 'POST' });
      setPost(res.post);
      setMessage({
        type: 'ok',
        text: `Meta Reel status: ${res.reel_status.videoPhase}${
          res.reel_status.publishingPhase ? ` (${res.reel_status.publishingPhase})` : ''
        }`,
      });
    });

  const handleDelete = () =>
    runAction('delete', async () => {
      if (!post) return;
      await apiRequest(`/api/posts/${post.id}`, { method: 'DELETE' });
      onChanged();
      onClose();
    });

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        className="w-full max-w-5xl rounded-xl border border-slate-200 bg-white overflow-hidden my-auto max-h-[92vh] flex flex-col"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 shrink-0">
          <div className="min-w-0">
            <div className="flex items-center gap-2.5 text-xs text-slate-500">
              <span className="capitalize">{post?.stage || 'loading'}</span>
              <span aria-hidden="true">·</span>
              <span className="uppercase">{post?.media_type}</span>
              {post?.is_sample ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="text-amber-700 font-medium">Sample Draft</span>
                </>
              ) : null}
              {post && (
                <>
                  <span aria-hidden="true">·</span>
                  <PostStatusLabel status={post.status} />
                </>
              )}
            </div>
            <h2 className="text-base font-semibold text-slate-900 truncate mt-0.5">
              {post?.title || 'Loading post...'}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close details"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="overflow-y-auto flex-1">
          {loading && !post ? (
            <div className="p-10 text-sm text-slate-500 text-center">Loading post record...</div>
          ) : post ? (
            <div className="grid grid-cols-1 lg:grid-cols-12">
              <div className="lg:col-span-7 p-6 space-y-5 border-b lg:border-b-0 lg:border-r border-slate-200">
                {message && (
                  <div
                    role="alert"
                    className={`rounded-lg border px-3.5 py-2.5 text-xs font-medium ${
                      message.type === 'ok'
                        ? 'border-emerald-200 bg-emerald-50 text-emerald-800'
                        : 'border-red-200 bg-red-50 text-red-800'
                    }`}
                  >
                    {message.text}
                  </div>
                )}

                {post.last_error && (
                  <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                    <div className="font-semibold mb-0.5">
                      Last Error {post.last_error_code ? `(${post.last_error_code})` : ''}
                    </div>
                    <p>{post.last_error}</p>
                  </div>
                )}

                <div className="space-y-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Title</label>
                    <input
                      type="text"
                      disabled={!isEditable}
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 disabled:bg-slate-50 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-600 mb-1">Caption</label>
                    <textarea
                      rows={4}
                      disabled={!isEditable}
                      value={editCaption}
                      onChange={(e) => setEditCaption(e.target.value)}
                      className="w-full rounded-lg border border-slate-300 disabled:bg-slate-50 px-3 py-2 text-sm text-slate-900"
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Hashtags</label>
                      <input
                        type="text"
                        disabled={!isEditable}
                        value={editHashtags}
                        onChange={(e) => setEditHashtags(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 disabled:bg-slate-50 px-3 py-2 text-sm text-slate-900"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-600 mb-1">Schedule Time</label>
                      <input
                        type="datetime-local"
                        disabled={!isEditable}
                        value={scheduleInput}
                        onChange={(e) => setScheduleInput(e.target.value)}
                        className="w-full rounded-lg border border-slate-300 disabled:bg-slate-50 px-3 py-2 text-sm text-slate-900"
                      />
                    </div>
                  </div>
                  {isEditable && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        onClick={handleSaveEdits}
                        disabled={busy !== null}
                        className="px-3.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        {busy === 'save' ? 'Saving...' : 'Save Edits'}
                      </button>
                    </div>
                  )}
                </div>

                {/* Production vs Publishing workflow controls */}
                <div className="pt-4 border-t border-slate-200 space-y-3">
                  <div className="text-xs font-semibold text-slate-900">
                    Workflow &amp; Publishing Controls
                  </div>
                  <div className="flex flex-wrap gap-2">
                    {post.stage === 'production' && post.status === 'draft' && (
                      <button
                        type="button"
                        onClick={() => handleTransition('submit_for_review')}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        Submit for Review
                      </button>
                    )}

                    {/* Server only accepts approve_to_queue from in_review; show it only then */}
                    {post.stage === 'production' && post.status === 'in_review' && (
                      <button
                        type="button"
                        onClick={() => handleTransition('approve_to_queue')}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 whitespace-nowrap"
                      >
                        <ShieldCheck className="w-3.5 h-3.5" />
                        Approve to Publishing Queue
                      </button>
                    )}

                    {post.stage === 'publishing' && post.status !== 'published' && (
                      <>
                        <button
                          type="button"
                          onClick={() => handlePublish('dry_run')}
                          disabled={busy !== null}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
                        >
                          <FlaskConical className="w-3.5 h-3.5" />
                          {busy === 'dry_run' ? 'Running Dry-Run...' : 'Run Dry-Run Validation'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleTransition('schedule')}
                          disabled={busy !== null || !scheduleInput}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
                        >
                          <CalendarClock className="w-3.5 h-3.5" />
                          Schedule
                        </button>
                        <button
                          type="button"
                          onClick={() => handleTransition('return_to_production')}
                          disabled={busy !== null}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 hover:bg-slate-100 rounded-lg whitespace-nowrap"
                        >
                          <ArrowLeft className="w-3.5 h-3.5" />
                          Return to Production
                        </button>
                      </>
                    )}

                    {post.status === 'failed' && (
                      <button
                        type="button"
                        onClick={() => handlePublish('dry_run')}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Retry Check
                      </button>
                    )}

                    {post.meta_video_id && (
                      <button
                        type="button"
                        onClick={handleCheckReelStatus}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Check Reel Status
                      </button>
                    )}

                    {(post.meta_post_id || post.meta_video_id) && (
                      <button
                        type="button"
                        onClick={handleSyncMetrics}
                        disabled={busy !== null}
                        className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 whitespace-nowrap"
                      >
                        <RefreshCw className="w-3.5 h-3.5" />
                        Sync Real Metrics
                      </button>
                    )}
                  </div>

                  {checks && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                      <div className="text-xs font-semibold text-slate-800">Dry-Run Check Results</div>
                      {checks.map((c) => (
                        <div key={c.name} className="flex items-start gap-2 text-xs">
                          {c.ok ? (
                            <CheckCircle2 className="w-3.5 h-3.5 text-emerald-600 mt-0.5 shrink-0" />
                          ) : (
                            <AlertTriangle className="w-3.5 h-3.5 text-amber-600 mt-0.5 shrink-0" />
                          )}
                          <span className="text-slate-700">
                            <span className="font-medium text-slate-900">{c.name}:</span> {c.detail}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {/* Explicit Live Publishing Safeguard */}
                  {post.stage === 'publishing' && post.status !== 'published' && (
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-3.5 space-y-2.5">
                      <div className="text-xs text-slate-700">
                        {dryRunMode ? (
                          <span>
                            <strong>Live publishing is locked.</strong> Global Dry-Run Mode is ON. Disable it in Setup &amp; Diagnostics only after verifying your Meta Page connection.
                          </span>
                        ) : profile?.connection_status !== 'verified' ? (
                          <span>
                            <strong>Live publishing is locked.</strong> The target Page ({profile?.name}) is not verified via Meta Graph API yet.
                          </span>
                        ) : (
                          <span>
                            Ready for confirmed live publish to <strong>{profile.page_name || profile.name}</strong>.
                          </span>
                        )}
                      </div>
                      {canLivePublish && (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={confirmLive}
                              onChange={(e) => setConfirmLive(e.target.checked)}
                              className="rounded border-slate-300 text-blue-700"
                            />
                            I approve publishing this post publicly on Facebook
                          </label>
                          <button
                            type="button"
                            disabled={!confirmLive || busy !== null}
                            onClick={() => handlePublish('live')}
                            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-emerald-700 text-white rounded-lg hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
                          >
                            <Send className="w-3.5 h-3.5" />
                            {busy === 'live' ? 'Publishing...' : 'Publish Live'}
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* Confirmed Meta metadata & metrics (never invented) */}
                <div className="pt-4 border-t border-slate-200">
                  <div className="text-xs font-semibold text-slate-900 mb-2.5">
                    Confirmed Meta Output &amp; Metrics
                  </div>
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                    <div>
                      <div className="text-slate-500">Views</div>
                      <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                        {formatMetric(post.metrics_views)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Reach</div>
                      <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                        {formatMetric(post.metrics_reach)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Engagement</div>
                      <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                        {formatMetric(post.metrics_engagement)}
                      </div>
                    </div>
                    <div>
                      <div className="text-slate-500">Avg Watch</div>
                      <div className="font-mono tabular-nums text-sm font-semibold text-slate-900 mt-0.5">
                        {formatWatchTime(post.metrics_avg_watch_ms)}
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-slate-500 font-mono">
                    <span>Meta ID: {post.meta_post_id || '—'}</span>
                    <span aria-hidden="true">·</span>
                    <span>Published: {formatDateTime(post.published_at)}</span>
                    <span aria-hidden="true">·</span>
                    <span>Key: {post.idempotency_key.slice(0, 18)}</span>
                    {post.meta_permalink_url && (
                      <a
                        href={post.meta_permalink_url}
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1 text-blue-700 hover:underline font-sans"
                      >
                        Open on Facebook <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>

                {/* Attempt Audit History */}
                <div className="pt-4 border-t border-slate-200">
                  <div className="text-xs font-semibold text-slate-900 mb-2">
                    Attempt History ({attempts.length})
                  </div>
                  {attempts.length === 0 ? (
                    <p className="text-xs text-slate-500">No dry-run or live attempts recorded yet.</p>
                  ) : (
                    <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg overflow-hidden">
                      {attempts.map((a) => (
                        <div key={a.id} className="px-3 py-2 text-xs flex items-center justify-between gap-3">
                          <div className="min-w-0">
                            <span className="font-medium text-slate-900">#{a.attempt_number} · {a.mode}</span>
                            <span className="text-slate-400 mx-1.5">/</span>
                            <span className="text-slate-600">{a.phase}</span>
                            {a.error_message && (
                              <div className="text-red-700 truncate mt-0.5">{a.error_message}</div>
                            )}
                          </div>
                          <div className="text-right shrink-0 font-mono text-[11px] text-slate-500 tabular-nums">
                            <div className={a.outcome === 'success' ? 'text-emerald-700' : 'text-red-700'}>
                              {a.outcome}
                            </div>
                            <div>{formatDateTime(a.created_at)}</div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-200 flex justify-between items-center">
                  <span className="text-xs text-slate-400 font-mono">
                    {post.media_original_name ? `${post.media_original_name} · ${formatBytes(post.media_size_bytes)}` : 'No binary uploaded'}
                  </span>
                  <button
                    type="button"
                    onClick={handleDelete}
                    disabled={busy !== null}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700 hover:underline"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete Post
                  </button>
                </div>
              </div>

              <div className="lg:col-span-5 p-6 bg-slate-50">
                <div className="text-xs font-medium text-slate-500 mb-3">
                  Preview · {profile?.name || 'Facebook Page'}
                </div>
                <PostPreviewCard
                  profile={profile}
                  mediaType={post.media_type}
                  title={editTitle}
                  caption={editCaption}
                  hashtags={editHashtags}
                  mediaUrl={post.media_url}
                  mediaMime={post.media_mime}
                  scheduledFor={post.scheduled_for}
                />
              </div>
            </div>
          ) : (
            <div className="p-10 text-sm text-slate-500 text-center">Post not found.</div>
          )}
        </div>
      </div>
    </div>
  );
}
