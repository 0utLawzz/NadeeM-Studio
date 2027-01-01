import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  FileEdit,
  LayoutDashboard,
  LogOut,
  Megaphone,
  Menu,
  Plus,
  Send,
  ShieldCheck,
  Users,
  Wrench,
  X,
} from 'lucide-react';
import { ReelProducer } from './components/ReelProducer';
import { FeaturePostsView } from './components/FeaturePostsView';
import { PostComposerModal } from './components/PostComposerModal';
import { PostDetailModal } from './components/PostDetailModal';
import { PostsTable } from './components/PostsTable';
import { ProfilesView } from './components/ProfilesView';
import { SetupAndDiagnosticsView } from './components/SetupAndDiagnosticsView';
import { ConnectionStatusLabel } from './components/StatusText';
import { StudioAuthGate } from './components/StudioAuthGate';
import { apiRequest, setAuthToken, setUnauthorizedHandler } from './lib/api';
import { formatDateTime, formatMetric } from './lib/format';
import type { OverviewResponse, Post } from './types';

type NavView =
  | 'overview'
  | 'production'
  | 'queue'
  | 'analytics'
  | 'profiles'
  | 'diagnostics'
  | 'features';

const NAV_ITEMS: Array<{ id: NavView; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'production', label: 'Production', icon: FileEdit },
  { id: 'queue', label: 'Queue', icon: Send },
  { id: 'analytics', label: 'Analytics', icon: BarChart3 },
  { id: 'profiles', label: 'Profiles', icon: Users },
  { id: 'diagnostics', label: 'Setup & Logs', icon: Wrench },
  { id: 'features', label: 'Feature Posts', icon: Megaphone },
];

const VIEW_LABELS: Record<NavView, string> = {
  overview: 'Overview',
  production: 'Production Drafts',
  queue: 'Publishing Queue',
  analytics: 'Verified Analytics',
  profiles: 'Profiles & Meta OAuth',
  diagnostics: 'Setup & Diagnostics',
  features: 'Feature Announcements',
};

export default function App() {
  const [authChecking, setAuthChecking] = useState(true);
  const [authenticated, setAuthenticated] = useState(false);
  const [authSetupMode, setAuthSetupMode] = useState<'env_passcode' | 'claimed_hash' | 'needs_setup'>('env_passcode');

  const [view, setView] = useState<NavView>('overview');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [activeProfileId, setActiveProfileId] = useState<string>('');
  const [overview, setOverview] = useState<OverviewResponse | null>(null);
  const [posts, setPosts] = useState<Post[]>([]);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [loadingPosts, setLoadingPosts] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [composerOpen, setComposerOpen] = useState(false);
  const [selectedPostId, setSelectedPostId] = useState<string | null>(null);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      setAuthenticated(false);
    });
    apiRequest<{
      setup_mode: 'env_passcode' | 'claimed_hash' | 'needs_setup';
      authenticated: boolean;
    }>('/api/studio-auth/status')
      .then((res) => {
        setAuthSetupMode(res.setup_mode);
        setAuthenticated(res.authenticated);
      })
      .catch(() => {
        setAuthenticated(false);
      })
      .finally(() => setAuthChecking(false));
    return () => setUnauthorizedHandler(null);
  }, []);

  const fetchOverview = useCallback(async () => {
    try {
      const query = activeProfileId ? `?profileId=${encodeURIComponent(activeProfileId)}` : '';
      const data = await apiRequest<OverviewResponse>(`/api/overview${query}`);
      setOverview(data);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to reach Studio backend.');
    } finally {
      setLoadingOverview(false);
    }
  }, [activeProfileId]);

  const fetchPosts = useCallback(async () => {
    setLoadingPosts(true);
    try {
      const params = new URLSearchParams();
      if (activeProfileId) params.set('profileId', activeProfileId);
      if (view === 'production') params.set('stage', 'production');
      if (view === 'queue') params.set('stage', 'publishing');
      if (view === 'analytics') params.set('status', 'published');
      if (statusFilter !== 'all' && view !== 'analytics') params.set('status', statusFilter);
      if (search.trim()) params.set('q', search.trim());
      const res = await apiRequest<{ posts: Post[] }>(`/api/posts?${params.toString()}`);
      setPosts(res.posts);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load posts.');
    } finally {
      setLoadingPosts(false);
    }
  }, [activeProfileId, view, statusFilter, search]);

  useEffect(() => {
    if (!authenticated) return;
    void fetchOverview();
  }, [fetchOverview, authenticated]);

  useEffect(() => {
    if (!authenticated) return;
    void fetchPosts();
  }, [fetchPosts, authenticated]);

  const handleLogout = async () => {
    try {
      await apiRequest('/api/studio-auth/logout', { method: 'POST' });
    } catch {
      // Clear local session regardless
    }
    setAuthToken(null);
    setAuthenticated(false);
    setOverview(null);
    setPosts([]);
  };

  if (authChecking) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center text-sm text-slate-500">
        Checking Studio session...
      </div>
    );
  }

  if (!authenticated) {
    return (
      <StudioAuthGate
        setupMode={authSetupMode}
        onAuthenticated={(token) => {
          setAuthToken(token);
          setAuthenticated(true);
          setError(null);
        }}
      />
    );
  }

  const refreshAll = () => {
    void fetchOverview();
    void fetchPosts();
  };

  const navigate = (next: NavView) => {
    setView(next);
    setStatusFilter('all');
    setSearch('');
    setMobileMenuOpen(false);
  };

  const profiles = overview?.profiles ?? [];
  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ||
    profiles.find((p) => p.is_default) ||
    profiles[0];
  const dryRunMode = overview?.env.dry_run_mode ?? true;

  const publishedPosts = posts.filter((p) => p.status === 'published');

  return (
    <div className="min-h-screen bg-slate-50 text-slate-900 flex flex-col lg:flex-row">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40 lg:hidden"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 w-60 bg-white border-r border-slate-200 flex flex-col transition-transform lg:static lg:translate-x-0 ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="h-16 px-5 border-b border-slate-200 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => navigate('overview')}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0"
          >
            <img
              src="/src/assets/images/studio_app_icon_1798416919141.jpg"
              alt="NadeeM Studio logo"
              className="w-7 h-7 rounded-md object-cover border border-slate-200"
            />
            <span className="font-display text-base font-semibold tracking-tight text-slate-900">
              NadeeM Studio
            </span>
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
            className="p-1.5 text-slate-500 lg:hidden"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary">
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => navigate(id)}
                className={`w-full flex items-center gap-2.5 px-3 py-2 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
                  active
                    ? 'bg-blue-50 text-blue-800'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className={`w-4 h-4 shrink-0 ${active ? 'text-blue-700' : 'text-slate-400'}`} />
                {label}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
          <div className="text-slate-500">Publishing Mode</div>
          <div className="flex items-center gap-1.5 font-medium text-slate-900">
            <ShieldCheck
              className={`w-3.5 h-3.5 ${dryRunMode ? 'text-emerald-700' : 'text-amber-700'}`}
            />
            {dryRunMode ? 'Dry-Run Safeguard ON' : 'Live Confirm Mode'}
          </div>
          {activeProfile && (
            <div className="pt-2 border-t border-slate-100">
              <div className="font-medium text-slate-800 truncate">{activeProfile.name}</div>
              <div className="mt-0.5">
                <ConnectionStatusLabel status={activeProfile.connection_status} />
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="w-full mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50 hover:text-slate-900 whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb + Single Primary Action */}
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="p-2 -ml-2 text-slate-600 hover:text-slate-900 lg:hidden"
            >
              <Menu className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 text-sm min-w-0 whitespace-nowrap">
              <span className="text-slate-500 hidden sm:inline">NadeeM Studio</span>
              <span className="text-slate-300 hidden sm:inline">/</span>
              <span className="font-semibold text-slate-900 truncate">{VIEW_LABELS[view]}</span>
            </div>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <select
              aria-label="Filter by brand profile"
              value={activeProfileId}
              onChange={(e) => setActiveProfileId(e.target.value)}
              className="hidden sm:block rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 focus:outline-none focus:border-blue-600"
            >
              <option value="">All Brand Pages</option>
              {profiles.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => setComposerOpen(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-lg hover:bg-blue-800 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              New Post
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto space-y-6">
          {error && (
            <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">
              {error}
            </div>
          )}

          {toast && (
            <div className="rounded-lg border border-blue-200 bg-blue-50 px-4 py-2.5 text-xs font-medium text-blue-900 flex items-center justify-between gap-3">
              <span>{toast}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-blue-700 hover:underline whitespace-nowrap"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* OVERVIEW */}
          {view === 'overview' && (
            <div className="space-y-8">
              <div className="flex flex-wrap items-end justify-between gap-4">
                <div>
                  <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
                    Publishing Studio
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    Separate production drafts from approved publishing. Test safely in dry-run mode until your Meta Page connection is verified.
                  </p>
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>API target {overview?.env.meta_graph_api_version || 'v27.0'}</span>
                  <span aria-hidden="true">·</span>
                  <span>{dryRunMode ? 'Dry-run active' : 'Live confirm active'}</span>
                </div>
              </div>

              {/* Clean 4-column KPI strip (real counts only, never invented metrics) */}
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                {[
                  {
                    label: 'Production Drafts',
                    value: loadingOverview ? '—' : formatMetric(overview?.counts.production ?? 0),
                    sub: `${overview?.counts.in_review ?? 0} in review`,
                  },
                  {
                    label: 'Publishing Queue',
                    value: loadingOverview ? '—' : formatMetric(overview?.counts.publishing_queue ?? 0),
                    sub: `${overview?.counts.dry_run_verified ?? 0} dry-run verified`,
                  },
                  {
                    label: 'Published Live',
                    value: loadingOverview ? '—' : formatMetric(overview?.counts.published ?? 0),
                    sub: `${overview?.counts.failed ?? 0} need attention`,
                  },
                  {
                    label: 'Synced Reach (API)',
                    value:
                      overview?.metrics.synced_posts && overview.metrics.synced_posts > 0
                        ? formatMetric(overview.metrics.total_reach)
                        : '—',
                    sub:
                      overview?.metrics.synced_posts && overview.metrics.synced_posts > 0
                        ? `${overview.metrics.synced_posts} synced post(s)`
                        : 'No live API data yet',
                  },
                ].map((stat) => (
                  <div
                    key={stat.label}
                    className="rounded-xl border border-slate-200 bg-white p-5"
                  >
                    <div className="text-xs font-medium text-slate-500">{stat.label}</div>
                    <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1.5">
                      {stat.value}
                    </div>
                    <div className="text-xs text-slate-500 mt-1">{stat.sub}</div>
                  </div>
                ))}
              </div>

              {/* Two-column split: Connection Readiness + Recent Queue */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
                <div className="lg:col-span-5 rounded-xl border border-slate-200 bg-white p-6 flex flex-col justify-between gap-5">
                  <div className="space-y-4">
                    <div className="flex items-center gap-3">
                      {activeProfile?.avatar_url ? (
                        <img
                          src={activeProfile.avatar_url}
                          alt={activeProfile.name}
                          referrerPolicy="no-referrer"
                          className="w-11 h-11 rounded-full object-cover border border-slate-200"
                        />
                      ) : (
                        <div className="w-11 h-11 rounded-full bg-slate-900 text-white text-xs font-semibold flex items-center justify-center">
                          NS
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="text-sm font-semibold text-slate-900 truncate">
                          {activeProfile?.name || 'NadeeM Says'}
                        </div>
                        <div className="mt-0.5">
                          <ConnectionStatusLabel
                            status={activeProfile?.connection_status || 'disconnected'}
                          />
                        </div>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-100 text-xs">
                      <div className="py-2.5 flex items-center justify-between gap-3">
                        <span className="text-slate-600">META_APP_ID &amp; SECRET</span>
                        <span
                          className={
                            overview?.env.meta_app_id_set && overview?.env.meta_app_secret_set
                              ? 'text-emerald-700 font-medium'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {overview?.env.meta_app_id_set && overview?.env.meta_app_secret_set
                            ? 'Configured'
                            : 'Missing'}
                        </span>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-3">
                        <span className="text-slate-600">TOKEN_ENCRYPTION_KEY</span>
                        <span
                          className={
                            overview?.env.token_encryption_key_persistent
                              ? 'text-emerald-700 font-medium'
                              : 'text-amber-700 font-medium'
                          }
                        >
                          {overview?.env.token_encryption_key_persistent
                            ? 'Persistent'
                            : 'Ephemeral'}
                        </span>
                      </div>
                      <div className="py-2.5 flex items-center justify-between gap-3">
                        <span className="text-slate-600">Page Access Token</span>
                        <span
                          className={
                            activeProfile?.has_token
                              ? 'text-emerald-700 font-medium'
                              : 'text-slate-600 font-medium'
                          }
                        >
                          {activeProfile?.has_token
                            ? `Stored (****${activeProfile.token_last_4})`
                            : 'Not Connected'}
                        </span>
                      </div>
                    </div>
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => navigate('profiles')}
                      className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-lg hover:bg-slate-800 whitespace-nowrap"
                    >
                      Configure Connection
                    </button>
                    <button
                      type="button"
                      onClick={() => navigate('diagnostics')}
                      className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-lg hover:bg-slate-50 whitespace-nowrap"
                    >
                      Setup Checklist
                    </button>
                  </div>
                </div>

                <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white overflow-hidden flex flex-col">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
                    <h2 className="text-sm font-semibold text-slate-900">Recent Activity</h2>
                    <button
                      type="button"
                      onClick={() => navigate('diagnostics')}
                      className="text-xs font-medium text-blue-700 hover:underline whitespace-nowrap"
                    >
                      View all logs
                    </button>
                  </div>
                  <div className="divide-y divide-slate-100 flex-1">
                    {(overview?.recent_logs ?? []).length === 0 ? (
                      <div className="p-6 text-xs text-slate-500 text-center">
                        No activity logged yet.
                      </div>
                    ) : (
                      (overview?.recent_logs ?? []).slice(0, 6).map((log) => (
                        <div key={log.id} className="px-5 py-3 flex items-start justify-between gap-4 text-xs">
                          <div className="min-w-0">
                            <span
                              className={`font-medium capitalize ${
                                log.level === 'error'
                                  ? 'text-red-700'
                                  : log.level === 'warn'
                                    ? 'text-amber-700'
                                    : 'text-slate-700'
                              }`}
                            >
                              {log.category}
                            </span>
                            <span className="text-slate-400 mx-1.5">·</span>
                            <span className="text-slate-700">{log.message}</span>
                          </div>
                          <span className="font-mono tabular-nums text-[11px] text-slate-400 shrink-0">
                            {formatDateTime(log.created_at)}
                          </span>
                        </div>
                      ))
                    )}
                  </div>
                </div>
              </div>

              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <h2 className="text-sm font-semibold text-slate-900">All Pipeline Posts</h2>
                  <button
                    type="button"
                    onClick={() => navigate('queue')}
                    className="text-xs font-medium text-blue-700 hover:underline"
                  >
                    Open Publishing Queue
                  </button>
                </div>
                <PostsTable
                  posts={posts.slice(0, 6)}
                  profiles={profiles}
                  loading={loadingPosts}
                  search={search}
                  onSearchChange={setSearch}
                  statusFilter={statusFilter}
                  onStatusFilterChange={setStatusFilter}
                  filterOptions={[
                    { value: 'all', label: 'All' },
                    { value: 'draft', label: 'Drafts' },
                    { value: 'in_review', label: 'Review' },
                    { value: 'approved', label: 'Approved' },
                    { value: 'dry_run_verified', label: 'Dry-Run OK' },
                    { value: 'published', label: 'Published' },
                  ]}
                  emptyTitle="No posts match this view"
                  emptyDescription="Create a production draft to upload an MP4 Reel or image post."
                  onOpenPost={(id) => setSelectedPostId(id)}
                  onNewPost={() => setComposerOpen(true)}
                />
              </div>
            </div>
          )}

          {/* PRODUCTION */}
          {view === 'production' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
                  Production Drafts
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Stage, edit, and preview Reels and image posts here. Nothing enters the Publishing Queue until explicitly approved.
                </p>
              </div>
              <ReelProducer profiles={profiles} activeProfileId={activeProfileId} onSaved={() => { void fetchPosts(); void fetchOverview(); }} />
              <PostsTable
                posts={posts}
                profiles={profiles}
                loading={loadingPosts}
                search={search}
                onSearchChange={setSearch}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                filterOptions={[
                  { value: 'all', label: 'All Production' },
                  { value: 'draft', label: 'Drafts' },
                  { value: 'in_review', label: 'In Review' },
                ]}
                emptyTitle="Production desk is empty"
                emptyDescription="Draft new Reels, images, or text announcements before moving them into review."
                onOpenPost={(id) => setSelectedPostId(id)}
                onNewPost={() => setComposerOpen(true)}
              />
            </div>
          )}

          {/* PUBLISHING QUEUE */}
          {view === 'queue' && (
            <div className="space-y-5">
              <div>
                <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
                  Publishing Queue
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Approved posts only. Run dry-run validation, schedule delivery, inspect duplicate checks, or publish live once Meta is verified.
                </p>
              </div>
              <PostsTable
                posts={posts}
                profiles={profiles}
                loading={loadingPosts}
                search={search}
                onSearchChange={setSearch}
                statusFilter={statusFilter}
                onStatusFilterChange={setStatusFilter}
                filterOptions={[
                  { value: 'all', label: 'All Queue' },
                  { value: 'approved', label: 'Approved' },
                  { value: 'dry_run_verified', label: 'Dry-Run OK' },
                  { value: 'scheduled', label: 'Scheduled' },
                  { value: 'published', label: 'Published' },
                  { value: 'failed', label: 'Failed' },
                ]}
                emptyTitle="Publishing Queue is clear"
                emptyDescription="Approve a draft in Production to move it into this queue for dry-run checks and scheduling."
                onOpenPost={(id) => setSelectedPostId(id)}
                onNewPost={() => setComposerOpen(true)}
              />
            </div>
          )}

          {/* ANALYTICS (strictly real API results only) */}
          {view === 'analytics' && (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-semibold text-slate-900 tracking-tight">
                  Verified Analytics
                </h1>
                <p className="text-sm text-slate-600 mt-1">
                  Metrics populate strictly from live Meta Graph API insights after a post is published. Dry-run and draft posts never display invented numbers.
                </p>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
                {[
                  ['Total Views (API)', formatMetric(overview?.metrics.total_views)],
                  ['Total Reach (API)', formatMetric(overview?.metrics.total_reach)],
                  ['Total Engagement (API)', formatMetric(overview?.metrics.total_engagement)],
                ].map(([label, val]) => (
                  <div key={label} className="rounded-xl border border-slate-200 bg-white p-5">
                    <div className="text-xs text-slate-500">{label}</div>
                    <div className="text-2xl font-semibold font-mono tabular-nums text-slate-900 mt-1">
                      {val}
                    </div>
                  </div>
                ))}
              </div>

              <div className="rounded-xl border border-slate-200 bg-white overflow-hidden">
                <div className="overflow-x-auto">
                  <table className="w-full text-left border-collapse">
                    <thead>
                      <tr className="border-b border-slate-200 bg-slate-50 text-xs font-medium text-slate-500">
                        <th className="py-2.5 px-4">Published Post</th>
                        <th className="py-2.5 px-4">Meta ID</th>
                        <th className="py-2.5 px-4">Published At</th>
                        <th className="py-2.5 px-4 text-right">Views</th>
                        <th className="py-2.5 px-4 text-right">Reach</th>
                        <th className="py-2.5 px-4 text-right">Engagement</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 text-xs">
                      {publishedPosts.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="py-12 px-6 text-center">
                            <div className="text-sm font-medium text-slate-900">
                              No live published posts yet
                            </div>
                            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                              Once you connect and verify NadeeM Says and publish a post live, confirmed post IDs, URLs, views, reach, and engagement will sync directly from Meta here.
                            </p>
                          </td>
                        </tr>
                      ) : (
                        publishedPosts.map((p) => (
                          <tr
                            key={p.id}
                            onClick={() => setSelectedPostId(p.id)}
                            className="hover:bg-slate-50 cursor-pointer"
                          >
                            <td className="py-3 px-4 font-medium text-slate-900">{p.title}</td>
                            <td className="py-3 px-4 font-mono text-slate-600">
                              {p.meta_post_id || '—'}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-slate-500">
                              {formatDateTime(p.published_at)}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-right">
                              {formatMetric(p.metrics_views)}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-right">
                              {formatMetric(p.metrics_reach)}
                            </td>
                            <td className="py-3 px-4 font-mono tabular-nums text-right">
                              {formatMetric(p.metrics_engagement)}
                            </td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            </div>
          )}

          {/* PROFILES */}
          {view === 'profiles' && (
            <ProfilesView profiles={profiles} env={overview?.env ?? null} onRefresh={refreshAll} />
          )}

          {/* SETUP & DIAGNOSTICS */}
          {view === 'diagnostics' && (
            <SetupAndDiagnosticsView onSettingsChanged={refreshAll} />
          )}

          {/* FEATURE POSTS */}
          {view === 'features' && (
            <FeaturePostsView
              profile={activeProfile}
              onDraftCreated={() => {
                refreshAll();
                setToast('Feature announcement added to Production Drafts.');
              }}
            />
          )}
        </main>

        {/* Quiet Footer with Credit to X */}
        <footer className="border-t border-slate-200 bg-white px-6 py-4 text-xs text-slate-500 flex flex-wrap items-center justify-between gap-3">
          <span>NadeeM Studio · Official Meta Graph API Publishing Console</span>
          <a
            href="https://x.com"
            target="_blank"
            rel="noreferrer"
            className="text-slate-600 hover:text-slate-900 font-medium whitespace-nowrap"
          >
            Credit &amp; Social Updates on X
          </a>
        </footer>
      </div>

      {/* Modals */}
      <PostComposerModal
        open={composerOpen}
        profiles={profiles}
        defaultProfileId={activeProfile?.id || 'profile_nadeem_says'}
        onClose={() => setComposerOpen(false)}
        onCreated={(_post, dupWarn) => {
          refreshAll();
          setToast(dupWarn || 'Draft saved to Production. Review and approve before publishing.');
        }}
      />

      <PostDetailModal
        postId={selectedPostId}
        profiles={profiles}
        dryRunMode={dryRunMode}
        onClose={() => setSelectedPostId(null)}
        onChanged={refreshAll}
      />
    </div>
  );
}
