import { useState } from 'react';
import { Film, Globe, Image as ImageIcon, MessageCircle, Share2, ThumbsUp } from 'lucide-react';
import type { PostMediaType, Profile } from '../types';

interface PostPreviewCardProps {
  profile: Profile | undefined;
  mediaType: PostMediaType;
  title: string;
  caption: string;
  hashtags: string;
  mediaUrl: string | null;
  mediaMime?: string | null;
  scheduledFor?: string | null;
}

export function PostPreviewCard({
  profile,
  mediaType,
  title,
  caption,
  hashtags,
  mediaUrl,
  mediaMime,
  scheduledFor,
}: PostPreviewCardProps) {
  const [imgFailed, setImgFailed] = useState(false);
  const displayName = profile?.page_name || profile?.name || 'NadeeM Says';
  const isVideo = Boolean(mediaUrl && (mediaMime?.includes('video') || mediaUrl.toLowerCase().endsWith('.mp4')));
  const combined = [caption.trim(), hashtags.trim()].filter(Boolean).join('\n\n');

  if (mediaType === 'reel') {
    return (
      <div className="mx-auto w-full max-w-[270px] rounded-xl border border-slate-200 bg-slate-950 overflow-hidden">
        <div className="relative aspect-[9/16] bg-slate-900 flex items-center justify-center">
          {mediaUrl && isVideo ? (
            <video
              src={mediaUrl}
              controls
              playsInline
              className="w-full h-full object-cover"
            />
          ) : mediaUrl && !imgFailed ? (
            <img
              src={mediaUrl}
              alt={title || 'Reel preview cover'}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-slate-400 px-6 text-center">
              <Film className="w-8 h-8" />
              <span className="text-xs">Upload an MP4 Reel (9:16) to preview playback</span>
            </div>
          )}

          <div className="pointer-events-none absolute inset-x-0 bottom-0 bg-gradient-to-t from-black/85 via-black/45 to-transparent p-3.5 text-white">
            <div className="flex items-center gap-2 mb-1.5">
              {profile?.avatar_url ? (
                <img
                  src={profile.avatar_url}
                  alt={displayName}
                  referrerPolicy="no-referrer"
                  className="w-6 h-6 rounded-full object-cover border border-white/30"
                />
              ) : (
                <div className="w-6 h-6 rounded-full bg-blue-700 text-[10px] font-semibold flex items-center justify-center">
                  {displayName.slice(0, 1).toUpperCase()}
                </div>
              )}
              <span className="text-xs font-semibold truncate">{displayName}</span>
            </div>
            <p className="text-[11px] leading-snug text-slate-100 line-clamp-3 whitespace-pre-wrap">
              {combined || title || 'Reel caption preview...'}
            </p>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="w-full rounded-xl border border-slate-200 bg-white overflow-hidden">
      <div className="flex items-center gap-2.5 p-3.5">
        {profile?.avatar_url ? (
          <img
            src={profile.avatar_url}
            alt={displayName}
            referrerPolicy="no-referrer"
            className="w-9 h-9 rounded-full object-cover border border-slate-200 shrink-0"
          />
        ) : (
          <div className="w-9 h-9 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center shrink-0">
            {displayName.slice(0, 2).toUpperCase()}
          </div>
        )}
        <div className="min-w-0">
          <div className="text-sm font-semibold text-slate-900 truncate">{displayName}</div>
          <div className="flex items-center gap-1 text-xs text-slate-500">
            <span>{scheduledFor ? 'Scheduled preview' : 'Just now'}</span>
            <span aria-hidden="true">·</span>
            <Globe className="w-3 h-3" />
          </div>
        </div>
      </div>

      <div className="px-3.5 pb-3 text-sm text-slate-800 whitespace-pre-wrap leading-relaxed">
        {combined || <span className="text-slate-400">Your caption and hashtags will appear here.</span>}
      </div>

      {mediaType === 'image' && (
        <div className="aspect-[4/3] bg-slate-100 border-y border-slate-200 flex items-center justify-center overflow-hidden">
          {mediaUrl && !imgFailed ? (
            <img
              src={mediaUrl}
              alt={title || 'Post image preview'}
              referrerPolicy="no-referrer"
              onError={() => setImgFailed(true)}
              className="w-full h-full object-cover"
            />
          ) : (
            <div className="flex flex-col items-center gap-2 text-slate-400 px-6 text-center">
              <ImageIcon className="w-7 h-7" />
              <span className="text-xs">Upload JPG, PNG, or WEBP to preview</span>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-around py-2.5 px-3 text-xs font-medium text-slate-500 border-t border-slate-100">
        <span className="inline-flex items-center gap-1.5">
          <ThumbsUp className="w-3.5 h-3.5" /> Like
        </span>
        <span className="inline-flex items-center gap-1.5">
          <MessageCircle className="w-3.5 h-3.5" /> Comment
        </span>
        <span className="inline-flex items-center gap-1.5">
          <Share2 className="w-3.5 h-3.5" /> Share
        </span>
      </div>
    </div>
  );
}
