import { Film, Image as ImageIcon, Search, Type } from 'lucide-react';
import { formatDateTime, formatMetric } from '../lib/format';
import type { Post, Profile } from '../types';
import { PostStatusLabel } from './StatusText';

interface PostsTableProps {
  posts: Post[];
  profiles: Profile[];
  loading: boolean;
  search: string;
  onSearchChange: (val: string) => void;
  statusFilter: string;
  onStatusFilterChange: (val: string) => void;
  filterOptions: Array<{ value: string; label: string }>;
  emptyTitle: string;
  emptyDescription: string;
  onOpenPost: (postId: string) => void;
  onNewPost: () => void;
}

export function PostsTable({
  posts,
  profiles,
  loading,
  search,
  onSearchChange,
  statusFilter,
  onStatusFilterChange,
  filterOptions,
  emptyTitle,
  emptyDescription,
  onOpenPost,
  onNewPost,
}: PostsTableProps) {
  const profileMap = new Map(profiles.map((p) => [p.id, p]));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full">
          {filterOptions.map((opt) => (
            <button
              key={opt.value}
              type="button"
              onClick={() => onStatusFilterChange(opt.value)}
              className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap shrink-0 transition-colors ${
                statusFilter === opt.value
                  ? 'bg-white text-slate-900 shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-64">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="search"
            value={search}
            onChange={(e) => onSearchChange(e.target.value)}
            placeholder="Search title, caption, tags..."
            className="w-full pl-8 pr-3 py-1.5 text-xs rounded-lg border border-slate-300 bg-white text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-600/20 focus:border-blue-600"
          />
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                <th className="py-2.5 px-4">Post</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Page</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Format</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Status</th>
                <th className="py-2.5 px-4 whitespace-nowrap">Schedule / Published</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Views</th>
                <th className="py-2.5 px-4 text-right whitespace-nowrap">Reach</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {loading ? (
                Array.from({ length: 3 }).map((_, idx) => (
                  <tr key={idx}>
                    <td colSpan={7} className="py-3.5 px-4">
                      <div className="h-4 bg-slate-100 rounded animate-pulse w-3/4" />
                    </td>
                  </tr>
                ))
              ) : posts.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 px-6 text-center">
                    <div className="text-sm font-medium text-slate-900">{emptyTitle}</div>
                    <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                      {emptyDescription}
                    </p>
                    <button
                      type="button"
                      onClick={onNewPost}
                      className="mt-4 px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 whitespace-nowrap"
                    >
                      New Production Draft
                    </button>
                  </td>
                </tr>
              ) : (
                posts.map((post) => {
                  const prof = profileMap.get(post.profile_id);
                  const MediaIcon =
                    post.media_type === 'reel'
                      ? Film
                      : post.media_type === 'image'
                        ? ImageIcon
                        : Type;
                  return (
                    <tr
                      key={post.id}
                      onClick={() => onOpenPost(post.id)}
                      className="hover:bg-slate-50 cursor-pointer transition-colors"
                    >
                      <td className="py-3 px-4 max-w-[340px]">
                        <div className="flex items-center gap-3 min-w-0">
                          {post.media_url && post.media_mime?.startsWith('image/') ? (
                            <img
                              src={post.media_url}
                              alt=""
                              referrerPolicy="no-referrer"
                              className="w-9 h-9 rounded-md object-cover border border-slate-200 shrink-0"
                            />
                          ) : (
                            <div className="w-9 h-9 rounded-md bg-slate-100 border border-slate-200 flex items-center justify-center text-slate-500 shrink-0">
                              <MediaIcon className="w-4 h-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="text-sm font-medium text-slate-900 truncate">
                              {post.title}
                            </div>
                            <div className="text-xs text-slate-500 truncate mt-0.5">
                              {post.is_sample ? 'Sample draft · ' : ''}
                              {post.caption || post.hashtags || 'No caption yet'}
                            </div>
                          </div>
                        </div>
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-700 whitespace-nowrap">
                        {prof?.page_name || prof?.name || '—'}
                      </td>
                      <td className="py-3 px-4 text-xs text-slate-600 capitalize whitespace-nowrap">
                        {post.media_type}
                      </td>
                      <td className="py-3 px-4 whitespace-nowrap">
                        <PostStatusLabel status={post.status} />
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-500 whitespace-nowrap">
                        {post.published_at
                          ? formatDateTime(post.published_at)
                          : post.scheduled_for
                            ? formatDateTime(post.scheduled_for)
                            : '—'}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-800 text-right whitespace-nowrap">
                        {formatMetric(post.metrics_views)}
                      </td>
                      <td className="py-3 px-4 font-mono tabular-nums text-xs text-slate-800 text-right whitespace-nowrap">
                        {formatMetric(post.metrics_reach)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
