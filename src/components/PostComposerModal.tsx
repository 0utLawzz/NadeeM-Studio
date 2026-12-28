import { useEffect, useState, type FormEvent } from 'react';
import { Film, Image as ImageIcon, Type, Upload, X } from 'lucide-react';
import { apiRequest } from '../lib/api';
import { formatBytes } from '../lib/format';
import type { Post, PostMediaType, Profile } from '../types';
import { PostPreviewCard } from './PostPreviewCard';

interface PostComposerModalProps {
  open: boolean;
  profiles: Profile[];
  defaultProfileId: string;
  onClose: () => void;
  onCreated: (post: Post, duplicateWarning: string | null) => void;
}

export function PostComposerModal({
  open,
  profiles,
  defaultProfileId,
  onClose,
  onCreated,
}: PostComposerModalProps) {
  const [profileId, setProfileId] = useState(defaultProfileId);
  const [mediaType, setMediaType] = useState<PostMediaType>('reel');
  const [title, setTitle] = useState('');
  const [caption, setCaption] = useState('');
  const [hashtags, setHashtags] = useState('#NadeeMSays ');
  const [scheduledFor, setScheduledFor] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setProfileId(defaultProfileId);
  }, [defaultProfileId, open]);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  if (!open) return null;

  const selectedProfile = profiles.find((p) => p.id === profileId) || profiles[0];
  const captionTotal = [caption.trim(), hashtags.trim()].filter(Boolean).join('\n\n').length;

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    if (title.trim().length < 2) {
      setError('Enter a descriptive post title.');
      return;
    }
    if (mediaType === 'reel' && file && file.type !== 'video/mp4') {
      setError('Facebook Reels require an MP4 file.');
      return;
    }
    if (captionTotal > 2200) {
      setError('Combined caption and hashtags exceed 2,200 characters.');
      return;
    }

    setSubmitting(true);
    try {
      const formData = new FormData();
      formData.append('profile_id', profileId);
      formData.append('title', title.trim());
      formData.append('caption', caption.trim());
      formData.append('hashtags', hashtags.trim());
      formData.append('media_type', mediaType);
      if (scheduledFor) {
        formData.append('scheduled_for', new Date(scheduledFor).toISOString());
      }
      if (file) {
        formData.append('media', file);
      }

      const res = await apiRequest<{
        post: Post;
        duplicate_warning: { id: string; title: string; status: string } | null;
      }>('/api/posts', {
        method: 'POST',
        body: formData,
      });

      const warn = res.duplicate_warning
        ? `Saved draft, note: content hash matches existing post "${res.duplicate_warning.title}" (${res.duplicate_warning.status}).`
        : null;
      setTitle('');
      setCaption('');
      setHashtags('#NadeeMSays ');
      setScheduledFor('');
      setFile(null);
      onCreated(res.post, warn);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create draft.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="composer-title"
        className="w-full max-w-5xl rounded-xl border border-slate-200 bg-white overflow-hidden my-auto"
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200">
          <div>
            <h2 id="composer-title" className="text-base font-semibold text-slate-900">
              New Production Draft
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Saved separately in Production until reviewed and approved for the Publishing Queue.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close composer"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="grid grid-cols-1 lg:grid-cols-12">
          <div className="lg:col-span-7 p-6 space-y-4 border-b lg:border-b-0 lg:border-r border-slate-200">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Brand Page
                </label>
                <select
                  value={profileId}
                  onChange={(e) => setProfileId(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                >
                  {profiles.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name} {p.page_name && p.page_name !== p.name ? `(${p.page_name})` : ''}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <span className="block text-xs font-medium text-slate-700 mb-1.5">
                  Post Format
                </span>
                <div className="grid grid-cols-3 gap-1 p-1 bg-slate-100 rounded-lg">
                  {(
                    [
                      ['reel', 'Reel', Film],
                      ['image', 'Image', ImageIcon],
                      ['text', 'Text', Type],
                    ] as const
                  ).map(([type, label, Icon]) => (
                    <button
                      key={type}
                      type="button"
                      onClick={() => {
                        setMediaType(type);
                        setFile(null);
                      }}
                      className={`inline-flex items-center justify-center gap-1.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        mediaType === type
                          ? 'bg-white text-slate-900 shadow-xs'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      <Icon className="w-3.5 h-3.5" />
                      {label}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                Internal Title
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="e.g., Weekly Creator Tip — Consistency Over Volume"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
              />
            </div>

            {mediaType !== 'text' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  {mediaType === 'reel' ? 'Upload Reel (.mp4, max 100 MB)' : 'Upload Image (JPG, PNG, WEBP)'}
                </label>
                <label className="flex items-center justify-between gap-3 rounded-lg border border-dashed border-slate-300 bg-slate-50 px-4 py-3 cursor-pointer hover:border-blue-500 hover:bg-blue-50/30 transition-colors">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <Upload className="w-4 h-4 text-slate-500 shrink-0" />
                    <span className="text-sm text-slate-700 truncate">
                      {file
                        ? `${file.name} (${formatBytes(file.size)})`
                        : mediaType === 'reel'
                          ? 'Select MP4 video file (9:16 recommended)'
                          : 'Select image file'}
                    </span>
                  </div>
                  <span className="text-xs font-medium text-blue-700 shrink-0 whitespace-nowrap">
                    Browse
                  </span>
                  <input
                    type="file"
                    accept={mediaType === 'reel' ? 'video/mp4,.mp4' : 'image/jpeg,image/png,image/webp'}
                    className="sr-only"
                    onChange={(e) => {
                      const chosen = e.target.files?.[0] || null;
                      setFile(chosen);
                    }}
                  />
                </label>
              </div>
            )}

            <div>
              <div className="flex items-center justify-between mb-1.5">
                <label className="text-xs font-medium text-slate-700">Caption</label>
                <span
                  className={`text-xs font-mono tabular-nums ${
                    captionTotal > 2200 ? 'text-red-600' : 'text-slate-500'
                  }`}
                >
                  {captionTotal} / 2200
                </span>
              </div>
              <textarea
                rows={4}
                value={caption}
                onChange={(e) => setCaption(e.target.value)}
                placeholder="Write the Facebook Page post caption or Reel description..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600 resize-y"
              />
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Hashtags
                </label>
                <input
                  type="text"
                  value={hashtags}
                  onChange={(e) => setHashtags(e.target.value)}
                  placeholder="#NadeeMSays #Reels"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1.5">
                  Optional Target Schedule
                </label>
                <input
                  type="datetime-local"
                  value={scheduledFor}
                  onChange={(e) => setScheduledFor(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
                />
              </div>
            </div>

            {error && (
              <p role="alert" className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2">
                {error}
              </p>
            )}

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-slate-700 rounded-lg hover:bg-slate-100 transition-colors whitespace-nowrap"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={submitting}
                className="px-4 py-2 text-sm font-medium text-white bg-blue-700 hover:bg-blue-800 disabled:opacity-60 rounded-lg transition-colors whitespace-nowrap"
              >
                {submitting ? 'Saving Draft...' : 'Save to Production'}
              </button>
            </div>
          </div>

          <div className="lg:col-span-5 p-6 bg-slate-50 flex flex-col">
            <div className="text-xs font-medium text-slate-500 mb-3">
              Live Preview · {mediaType === 'reel' ? 'Facebook Reel (9:16)' : 'Facebook Page Post'}
            </div>
            <div className="flex-1 flex items-start justify-center">
              <PostPreviewCard
                profile={selectedProfile}
                mediaType={mediaType}
                title={title}
                caption={caption}
                hashtags={hashtags}
                mediaUrl={previewUrl}
                mediaMime={file?.type ?? null}
                scheduledFor={scheduledFor || null}
              />
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
