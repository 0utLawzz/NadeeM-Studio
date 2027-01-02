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
  Sun,
  Moon,
  ChevronRight,
} from 'lucide-react';
import { ReelProducer } from './components/ReelProducer';
import { StudioOverview } from './components/StudioOverview';
import { DestinationManager } from './components/DestinationManager';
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
  { id: 'queue', label: 'Publishing Queue', icon: Send },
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
  const [productionStep,setProductionStep]=useState(1);
  const [theme,setTheme]=useState<'light'|'dark'>(()=>{try{return localStorage.getItem('nadeem-studio-theme')==='dark'?'dark':'light'}catch{return 'light'}});
  useEffect(()=>{document.documentElement.dataset.studioTheme=theme;try{localStorage.setItem('nadeem-studio-theme',theme)}catch{}},[theme]);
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
    if(next==='production'&&view!=='production')setProductionStep(1);
    setStatusFilter('all');
    setSearch('');
    setMobileMenuOpen(false);
  };

  const openProduction=(step:number,profileId?:string)=>{if(profileId)setActiveProfileId(profileId);navigate('production');setProductionStep(step);};
  const profiles = overview?.profiles ?? [];
  const activeProfile =
    profiles.find((p) => p.id === activeProfileId) ||
    profiles.find((p) => p.is_default) ||
    profiles[0];
  const dryRunMode = overview?.env.dry_run_mode ?? true;

  const publishedPosts = posts.filter((p) => p.status === 'published');

  return (
    <div className="studio-shell studio-orbit-shell min-h-screen flex flex-col">
      {/* Mobile Sidebar Backdrop */}
      {mobileMenuOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-900/40"
          onClick={() => setMobileMenuOpen(false)}
        />
      )}

      {/* Sidebar Navigation */}
      <aside
        className={`studio-sidebar fixed inset-y-0 left-0 z-50 w-56 flex flex-col transition-transform ${
          mobileMenuOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="studio-brand px-4 pt-6 pb-5 flex items-center justify-between shrink-0">
          <button
            type="button"
            onClick={() => navigate('overview')}
            className="flex items-center gap-2.5 whitespace-nowrap shrink-0"
          >
            <img
              src="/src/assets/images/studio_app_icon_1798416919141.jpg"
              alt="NadeeM Studio logo"
              className="w-10 h-10 rounded-xl object-cover border border-white/20"
            />
            <span className="studio-brand-name text-left"><b>NadeeM Studio</b><small>Creative workspace</small></span>
          </button>
          <button
            type="button"
            onClick={() => setMobileMenuOpen(false)}
            aria-label="Close navigation"
            className="p-1.5 text-white"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="studio-workspace"><div className="studio-avatar">{(activeProfile?.name||'NS').split(' ').map(x=>x[0]).join('').slice(0,2).toUpperCase()}</div><div><b>{activeProfile?.name||'NadeeM Studio'}</b><small>Brand workspace</small></div></div>
        <nav className="studio-nav flex-1 px-3 py-4 space-y-1 overflow-y-auto" aria-label="Primary"><div className="studio-nav-label">Workspace</div>
          {NAV_ITEMS.map(({ id, label, icon: Icon }) => {
            const active = view === id;
            return (
              <button
                key={id}
                type="button"
                onClick={() => navigate(id)}
                className={`studio-navbtn w-full flex items-center gap-2.5 px-3 py-2.5 text-sm font-medium rounded-xl transition-colors whitespace-nowrap ${active?'active':''}`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                {label}
              </button>
            );
          })}
        </nav>

        <div className="studio-sidebar-footer p-4 space-y-2 text-xs">
          <div className="text-slate-500">Publishing Mode</div>
          <div className="studio-safe-status flex items-center gap-1.5 font-medium">
            <ShieldCheck
              className={`w-3.5 h-3.5 ${dryRunMode ? 'text-emerald-700' : 'text-amber-700'}`}
            />
            {dryRunMode ? 'Dry-Run Safeguard ON' : 'Live Confirm Mode'}
          </div>
          {activeProfile && (
            <div className="pt-2 studio-side-divider">
              <div className="font-medium text-white truncate">{activeProfile.name}</div>
              <div className="mt-0.5">
                <ConnectionStatusLabel status={activeProfile.connection_status} />
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => void handleLogout()}
            className="studio-signout w-full mt-2 inline-flex items-center justify-center gap-1.5 px-3 py-2 text-xs font-medium rounded-xl whitespace-nowrap"
          >
            <LogOut className="w-3.5 h-3.5" />
            Sign Out
          </button>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="studio-main flex-1 min-w-0 flex flex-col">
        {/* Top Bar Contract: Breadcrumb + Single Primary Action */}
        <header className="studio-topbar px-3 sm:px-6 flex items-center justify-between gap-2 shrink-0">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="Open navigation"
              className="studio-menu-trigger p-2 -ml-2 text-slate-600 hover:text-slate-900"
            >
              <Menu className="w-5 h-5" />
            </button>
            <button className="studio-top-brand" onClick={()=>navigate('overview')}><span className="studio-brand-mark">N</span><span><b>NadeeM Studio</b><small>Creative workspace</small></span></button>
          </div>

          <nav className="studio-pills studio-quick" aria-label="Quick navigation">{NAV_ITEMS.filter(n=>['overview','production','queue','analytics','profiles'].includes(n.id)).map(({id,label,icon:Icon})=><button key={id} aria-current={view===id?'page':undefined} aria-label={'Open '+(id==='queue'?'Publishing':label)+' tab'} className={view===id?'on':''} onClick={()=>navigate(id)}><Icon size={14}/>{id==='queue'?'Publishing':label}</button>)}</nav>
          <div className="studio-top-actions flex items-center gap-2 shrink-0">
            <div className="studio-pills" aria-label="Color theme"><button aria-label="Light theme" aria-pressed={theme==='light'} title="Light theme" className={theme==='light'?'on':''} onClick={()=>setTheme('light')}><Sun size={15}/><span className="studio-theme-label">Light</span></button><button aria-label="Dark theme" aria-pressed={theme==='dark'} title="Dark theme" className={theme==='dark'?'on':''} onClick={()=>setTheme('dark')}><Moon size={15}/><span className="studio-theme-label">Dark</span></button></div>
            <select
              aria-label="Filter by brand profile"
              value={activeProfileId}
              onChange={(e) => setActiveProfileId(e.target.value)}
              className="studio-profile-select hidden md:block rounded-xl border border-slate-200 bg-white px-2.5 py-2 text-xs font-medium text-slate-700 focus:outline-none focus:border-teal-600"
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
              aria-label="New Post"
              className="studio-primary whitespace-nowrap shrink-0"
            >
              <Plus className="w-3.5 h-3.5" />
              <span className="studio-new-label">New Post</span>
            </button>
          </div>
        </header>

        <div className="studio-context"><span><ShieldCheck size={14}/> {dryRunMode?'Dry-run safeguard ON':'Live confirm mode'}</span><span>{VIEW_LABELS[view]}</span><button onClick={()=>void handleLogout()} aria-label="Sign out"><LogOut size={14}/> <span>Sign out</span></button></div>
        <main className="studio-content flex-1 p-3 sm:p-6 lg:p-7 w-full mx-auto space-y-6">
          {import.meta.env.VITE_STUDIO_HOSTED_PREVIEW === "true" && <div role="status" className="rounded-lg border border-amber-400 bg-amber-50 px-4 py-3 text-sm text-amber-900">Hosted evaluation only · Neon review snapshot. Imported drafts and private media are read-only; publishing remains in Local Studio.</div>}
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
            <div className="space-y-6">
              <StudioOverview profiles={profiles} activeProfileId={activeProfileId} overview={overview}
                onOpenProduction={openProduction} onOpenQueue={()=>navigate('queue')} onProfiles={()=>navigate('profiles')}/>
              <div className="space-y-3">
                <div className="flex items-center justify-between">
                  <div><h2 className="text-sm font-semibold text-slate-900">Legacy drafts and posts</h2><p className="text-xs text-slate-500">Account delivery statuses above are authoritative for multi-account posts.</p></div>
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
              <ReelProducer profiles={profiles} activeProfileId={activeProfileId} initialStep={productionStep} onSaved={() => { void fetchPosts(); void fetchOverview(); }} />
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
                  Approved posts only. Plan local slots, verify exact Meta or YouTube accounts, and use explicit live consent for approved media.
                </p>
              </div>
              {activeProfile&&<DestinationManager profileId={activeProfile.id}/>}
              <h2 className="font-semibold text-slate-900 text-sm">Legacy publishing records</h2>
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
                  This legacy analytics table displays synced Meta Graph API insights only. YouTube status and available video counts are in the account board. No draft or dry-run metrics are invented.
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
                              No synced legacy publishing records
                            </div>
                            <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto">
                              Account-specific Meta and YouTube delivery records are available on the Publishing Queue. This legacy metrics table only displays synced legacy post records; no views or reach are invented.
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
          <span>NadeeM Studio · Multi-account publishing console</span>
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

