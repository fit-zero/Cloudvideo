import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, type User } from 'firebase/auth';
import {
  BarChart3,
  Film,
  Layers,
  Lock,
  Menu,
  Play,
  Plus,
  Search,
  Share2,
  Shield,
  Trash2,
  UserCircle,
  X,
} from 'lucide-react';
import { Jw6VideoPlayer } from './components/Jw6VideoPlayer';
import { AnalyticsDashboardView } from './components/AnalyticsDashboardView';
import { RemoteProfileView } from './components/RemoteProfileView';
import { ShareAccessModal } from './components/ShareAccessModal';
import { ShareViewerPage } from './components/ShareViewerPage';
import { TranscodeQueueView } from './components/TranscodeQueueView';
import { UploadModal } from './components/UploadModal';
import { VideoThumbnail } from './components/VideoThumbnail';
import {
  auth,
  signInWithGooglePopup,
  signOutFirebase,
  testConnection,
} from './lib/firebase';
import {
  deleteVideoInFirestore,
  loadOrCreateUserProfile,
  saveUserProfilePreferences,
  syncSharePolicyToFirestore,
  syncVideoAndRenditionsToFirestore,
} from './lib/firestoreSync';
import {
  QUALITY_TIERS,
  formatBytes,
  formatDuration,
  type ShareVisibility,
} from './lib/vaultValidation';
import type { AbrMode } from './lib/abrEngine';
import type { RemoteUserProfile, SharePolicyRecord, VideoRecord } from './types/vault';

type ActiveSection = 'library' | 'queue' | 'analytics' | 'shares' | 'profile';

const VISIBILITY_THAI: Record<ShareVisibility, string> = {
  public: 'สาธารณะ',
  unlisted: 'เฉพาะผู้มีลิงก์',
  restricted: 'เฉพาะบัญชีที่อนุญาต',
  private: 'ส่วนตัว',
};

export default function App() {
  const [shareRouteId, setShareRouteId] = useState<string | null>(() => {
    const params = new URLSearchParams(window.location.search);
    return params.get('share');
  });

  const [section, setSection] = useState<ActiveSection>('library');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [authReady, setAuthReady] = useState(false);
  const [currentUser, setCurrentUser] = useState<User | null>(null);
  const [remoteProfile, setRemoteProfile] = useState<RemoteUserProfile | null>(null);
  const [firestoreConnected, setFirestoreConnected] = useState(true);

  const [videos, setVideos] = useState<VideoRecord[]>([]);
  const [shares, setShares] = useState<Record<string, SharePolicyRecord>>({});
  const [loadingVideos, setLoadingVideos] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [visibilityFilter, setVisibilityFilter] = useState<'all' | ShareVisibility>('all');

  const [uploadOpen, setUploadOpen] = useState(false);
  const [selectedSampleVideoId, setSelectedSampleVideoId] = useState<string | null>(null);
  const [playingVideo, setPlayingVideo] = useState<VideoRecord | null>(null);
  const [sharingVideo, setSharingVideo] = useState<VideoRecord | null>(null);
  const samplePlayerRef = useRef<HTMLElement | null>(null);

  // Startup Firestore connection check + Auth listener
  useEffect(() => {
    void testConnection().then(setFirestoreConnected);

    const unsubscribe = onAuthStateChanged(auth, async (user) => {
      setCurrentUser(user);
      setAuthReady(true);
      if (user) {
        try {
          const prof = await loadOrCreateUserProfile(user);
          if (prof) setRemoteProfile(prof);
        } catch (err) {
          console.error('Failed to load remote user profile:', err);
        }
      } else {
        setRemoteProfile(null);
      }
    });
    return unsubscribe;
  }, []);

  const fetchVaultData = useCallback(async () => {
    try {
      const query = currentUser?.uid ? `?ownerId=${encodeURIComponent(currentUser.uid)}` : '';
      const res = await fetch(`/api/videos${query}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as {
        videos: VideoRecord[];
        shares: Record<string, SharePolicyRecord>;
      };
      setVideos(payload.videos);
      setShares(payload.shares);
      setLoadError(null);
      setLoadingVideos(false);

      // Sync active user's videos to Firestore
      if (currentUser) {
        for (const v of payload.videos) {
          if (v.ownerId === currentUser.uid) {
            void syncVideoAndRenditionsToFirestore(currentUser, v);
            const s = payload.shares[v.shareId];
            if (s) void syncSharePolicyToFirestore(currentUser, s);
          }
        }
      }
    } catch (err) {
      setLoadError(`ไม่สามารถโหลดข้อมูลคลังวิดีโอได้: ${String(err)}`);
      setLoadingVideos(false);
    }
  }, [currentUser?.uid]);

  useEffect(() => {
    if (!authReady) return;
    void fetchVaultData();
  }, [authReady, fetchVaultData]);

  // Poll while background transcoding jobs are active
  const hasActiveJobs = useMemo(
    () => videos.some((v) => v.transcodeStatus === 'queued' || v.transcodeStatus === 'processing'),
    [videos],
  );

  useEffect(() => {
    if (!hasActiveJobs) return;
    const timer = window.setInterval(() => {
      void fetchVaultData();
    }, 1200);
    return () => window.clearInterval(timer);
  }, [hasActiveJobs, fetchVaultData]);

  const handleSignIn = async () => {
    try {
      await signInWithGooglePopup();
    } catch (err) {
      console.error('Google Sign-In error:', err);
    }
  };

  const handleSignOut = async () => {
    await signOutFirebase();
  };

  const handleSaveProfile = async (prefs: {
    displayName: string;
    defaultAbrMode: AbrMode;
    defaultVisibility: ShareVisibility;
    autoTranscode: boolean;
  }) => {
    if (currentUser) {
      await saveUserProfilePreferences(currentUser, prefs);
      setRemoteProfile((prev) => (prev ? { ...prev, ...prefs } : null));
    } else {
      setRemoteProfile({
        uid: 'demo_creator',
        displayName: prefs.displayName,
        email: '',
        photoUrl: '',
        defaultAbrMode: prefs.defaultAbrMode,
        defaultVisibility: prefs.defaultVisibility,
        autoTranscode: prefs.autoTranscode,
      });
    }
  };

  const handleUploaded = (video: VideoRecord, share: SharePolicyRecord) => {
    setVideos((prev) => [video, ...prev]);
    setShares((prev) => ({ ...prev, [share.shareId]: share }));
    if (currentUser && video.ownerId === currentUser.uid) {
      void syncVideoAndRenditionsToFirestore(currentUser, video);
      void syncSharePolicyToFirestore(currentUser, share);
    }
    setSection('queue');
  };

  const handleTriggerDemoIngest = async () => {
    const ownerId = currentUser?.uid || 'demo_creator';
    const res = await fetch('/api/videos/demo-ingest', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ownerId,
        title: `วิดีโอนำเข้าอัตโนมัติ ${new Date().toLocaleTimeString('th-TH')}`,
        preset: 'city',
        visibility: remoteProfile?.defaultVisibility || 'private',
      }),
    });
    if (res.ok) {
      const payload = (await res.json()) as { video: VideoRecord; share: SharePolicyRecord };
      handleUploaded(payload.video, payload.share);
    }
  };

  const handleDeleteVideo = async (video: VideoRecord) => {
    const res = await fetch(`/api/videos/${encodeURIComponent(video.videoId)}`, {
      method: 'DELETE',
    });
    if (res.ok) {
      setVideos((prev) => prev.filter((item) => item.videoId !== video.videoId));
      setShares((prev) => {
        const next = { ...prev };
        delete next[video.shareId];
        return next;
      });
      if (currentUser && video.ownerId === currentUser.uid) {
        void deleteVideoInFirestore(currentUser, video.videoId, video.shareId);
      }
    }
  };

  const handleShareSaved = (share: SharePolicyRecord, video: VideoRecord) => {
    setShares((prev) => ({ ...prev, [share.shareId]: share }));
    setVideos((prev) => prev.map((v) => (v.videoId === video.videoId ? video : v)));
    if (currentUser && share.ownerId === currentUser.uid) {
      void syncSharePolicyToFirestore(currentUser, share);
    }
  };

  const openSharePreview = (shareId: string) => {
    setSharingVideo(null);
    const url = new URL(window.location.href);
    url.searchParams.set('share', shareId);
    window.history.pushState({}, '', url.toString());
    setShareRouteId(shareId);
  };

  const closeSharePreview = () => {
    const url = new URL(window.location.href);
    url.searchParams.delete('share');
    window.history.pushState({}, '', url.toString());
    setShareRouteId(null);
  };

  const filteredVideos = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return videos.filter((v) => {
      if (visibilityFilter !== 'all' && v.visibility !== visibilityFilter) return false;
      if (!q) return true;
      return (
        v.title.toLowerCase().includes(q) ||
        v.originalFileName.toLowerCase().includes(q) ||
        v.extension.toLowerCase().includes(q)
      );
    });
  }, [videos, searchQuery, visibilityFilter]);

  const samplePreviewVideo = useMemo(() => {
    if (selectedSampleVideoId) {
      const explicit = videos.find((v) => v.videoId === selectedSampleVideoId);
      if (explicit) return explicit;
    }
    return (
      videos.find((v) => v.transcodeStatus === 'completed') ||
      videos[0] ||
      null
    );
  }, [videos, selectedSampleVideoId]);

  const handleSelectLibraryVideo = (video: VideoRecord) => {
    setSelectedSampleVideoId(video.videoId);
    samplePlayerRef.current?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  };

  const activeQueueCount = videos.filter(
    (v) => v.transcodeStatus === 'queued' || v.transcodeStatus === 'processing',
  ).length;
  const completedCount = videos.filter((v) => v.transcodeStatus === 'completed').length;
  const sharedCount = Object.values(shares).filter((s) => s.visibility !== 'private').length;

  if (shareRouteId) {
    return (
      <ShareViewerPage
        shareId={shareRouteId}
        currentUser={currentUser}
        onSignIn={handleSignIn}
        onBackToVault={closeSharePreview}
      />
    );
  }

  const sectionLabels: Record<ActiveSection, string> = {
    library: 'คลังวิดีโอทั้งหมด',
    queue: 'คิวแปลงไฟล์ 4 ระดับ',
    analytics: 'วิเคราะห์ยอดรับชม',
    shares: 'ลิงก์แชร์ที่ปลอดภัย',
    profile: 'โปรไฟล์ระยะไกล',
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col lg:flex-row">
      {/* Desktop Sidebar (256px) */}
      <aside className="hidden lg:flex lg:w-64 lg:flex-col lg:fixed lg:inset-y-0 bg-white border-r border-slate-200">
        <div className="px-6 py-5 border-b border-slate-200">
          <a
            href="/"
            className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap block"
          >
            KlangVault
          </a>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1" aria-label="เมนูหลักคลังวิดีโอ">
          <button
            type="button"
            onClick={() => setSection('library')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              section === 'library'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Film className="w-4 h-4 shrink-0" />
            คลังวิดีโอ
          </button>

          <button
            type="button"
            onClick={() => setSection('queue')}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              section === 'queue'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <span className="flex items-center gap-3">
              <Layers className="w-4 h-4 shrink-0" />
              คิวแปลงไฟล์ 4 ระดับ
            </span>
            {activeQueueCount > 0 && (
              <span className="font-mono text-xs tabular-nums text-blue-700">
                {activeQueueCount}
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={() => setSection('analytics')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              section === 'analytics'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <BarChart3 className="w-4 h-4 shrink-0" />
            วิเคราะห์ยอดรับชม
          </button>

          <button
            type="button"
            onClick={() => setSection('shares')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              section === 'shares'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <Shield className="w-4 h-4 shrink-0" />
            ลิงก์แชร์ที่ปลอดภัย
          </button>

          <button
            type="button"
            onClick={() => setSection('profile')}
            className={`w-full flex items-center gap-3 px-3 py-2.5 text-sm font-medium rounded-lg transition-colors whitespace-nowrap ${
              section === 'profile'
                ? 'bg-blue-50 text-blue-700'
                : 'text-slate-700 hover:bg-slate-100'
            }`}
          >
            <UserCircle className="w-4 h-4 shrink-0" />
            โปรไฟล์ระยะไกล
          </button>
        </nav>

        <div className="p-4 border-t border-slate-200 text-xs text-slate-500 space-y-1">
          <div className="font-medium text-slate-800 truncate">
            {currentUser ? currentUser.displayName || currentUser.email : 'โหมดสาธิตท้องถิ่น'}
          </div>
          <div className="truncate">
            {currentUser ? currentUser.email : 'เชื่อมต่อ Google เพื่อซิงค์คลาวด์'}
          </div>
        </div>
      </aside>

      {/* Main Content Area */}
      <div className="flex-1 lg:pl-64 flex flex-col min-w-0">
        {/* Top Bar Contract: Breadcrumb Left — Primary Action Right */}
        <header className="sticky top-0 z-30 bg-white border-b border-slate-200 px-4 sm:px-8 py-3.5">
          <div className="flex items-center justify-between gap-4">
            <div className="flex items-center gap-3 min-w-0">
              <button
                type="button"
                onClick={() => setMobileMenuOpen((v) => !v)}
                aria-label="เปิดเมนูนำทาง"
                className="lg:hidden p-2 text-slate-700 hover:bg-slate-100 rounded-lg"
              >
                {mobileMenuOpen ? <X className="w-5 h-5" /> : <Menu className="w-5 h-5" />}
              </button>
              <nav aria-label="Breadcrumb" className="text-sm text-slate-500 truncate">
                <span className="font-semibold text-slate-900 lg:hidden">KlangVault</span>
                <span className="hidden lg:inline">
                  KlangVault
                  <span className="mx-2 text-slate-300">/</span>
                  <span className="text-slate-800 font-medium">{sectionLabels[section]}</span>
                </span>
              </nav>
            </div>

            <div className="flex items-center gap-3 shrink-0">
              <button
                type="button"
                onClick={() => setUploadOpen(true)}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
              >
                <Plus className="w-4 h-4" />
                อัปโหลดวิดีโอ
              </button>
            </div>
          </div>

          {mobileMenuOpen && (
            <nav className="lg:hidden pt-3 mt-3 border-t border-slate-100 flex flex-wrap gap-2">
              {(['library', 'queue', 'analytics', 'shares', 'profile'] as ActiveSection[]).map((key) => (
                <button
                  key={key}
                  type="button"
                  onClick={() => {
                    setSection(key);
                    setMobileMenuOpen(false);
                  }}
                  className={`px-3 py-1.5 text-xs font-medium rounded-md whitespace-nowrap ${
                    section === key
                      ? 'bg-blue-600 text-white'
                      : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  {sectionLabels[key]}
                </button>
              ))}
            </nav>
          )}
        </header>

        <main className="flex-1 p-4 sm:p-8 max-w-7xl w-full mx-auto space-y-6">
          {section === 'library' && (
            <>
              {/* Hero / Summary Strip */}
              <section className="space-y-4">
                <div>
                  <h1 className="text-2xl font-semibold text-slate-900 text-balance">
                    คลังฝากไฟล์วิดีโอส่วนตัวและสตรีมมิงแบบปรับบิตเรตอัตโนมัติ
                  </h1>
                  <p className="text-sm text-slate-600 mt-1">
                    รับเฉพาะไฟล์วิดีโอ (.mp4, .mkv, .mov, .avi, .webm, .flv, .3gp, .m4v, .ts) แปลง 4 ระดับเบื้องหลัง และคุมสิทธิ์แชร์ละเอียด
                  </p>
                </div>

                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">วิดีโอในคลัง</div>
                    <div className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
                      {videos.length}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">แปลงครบ 4 ระดับ</div>
                    <div className="text-2xl font-semibold text-emerald-700 font-mono tabular-nums mt-1">
                      {completedCount}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">กำลังแปลงเบื้องหลัง</div>
                    <div className="text-2xl font-semibold text-amber-700 font-mono tabular-nums mt-1">
                      {activeQueueCount}
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <div className="text-xs text-slate-500">ลิงก์แชร์ที่เปิดใช้งาน</div>
                    <div className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
                      {sharedCount}
                    </div>
                  </div>
                </div>
              </section>

              {/* Sample Video Player Above Search Bar */}
              {samplePreviewVideo && (
                <section
                  ref={samplePlayerRef}
                  data-testid="sample-video-player-section"
                  aria-label="เครื่องเล่นวิดีโอตัวอย่าง"
                  className="space-y-2"
                >
                  <Jw6VideoPlayer
                    video={samplePreviewVideo}
                    initialMode={remoteProfile?.defaultAbrMode || 'auto'}
                    inline
                    fullWidth
                    deferViewUntilPlay
                    viewSource="direct"
                    headerBadge="เครื่องเล่นวิดีโอตัวอย่าง · JW Player 6 (JW6)"
                  />
                </section>
              )}

              {/* Search & Visibility Filter Toolbar */}
              <section className="flex flex-wrap items-center justify-between gap-4">
                <div className="relative flex-1 min-w-[240px] max-w-md">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <label htmlFor="vault-search-input" className="sr-only">
                    ค้นหาวิดีโอในคลัง
                  </label>
                  <input
                    id="vault-search-input"
                    type="search"
                    value={searchQuery}
                    onChange={(e) => setSearchQuery(e.target.value)}
                    placeholder="ค้นหาชื่อวิดีโอ, ชื่อไฟล์ หรือสกุล..."
                    className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>

                <div
                  className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg overflow-x-auto max-w-full"
                  role="group"
                  aria-label="กรองตามสิทธิ์การมองเห็น"
                >
                  {(
                    [
                      ['all', 'ทั้งหมด'],
                      ['public', 'สาธารณะ'],
                      ['unlisted', 'เฉพาะผู้มีลิงก์'],
                      ['restricted', 'เฉพาะบัญชี'],
                      ['private', 'ส่วนตัว'],
                    ] as const
                  ).map(([val, label]) => (
                    <button
                      key={val}
                      type="button"
                      onClick={() => setVisibilityFilter(val)}
                      className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                        visibilityFilter === val
                          ? 'bg-white text-slate-900 shadow-sm'
                          : 'text-slate-600 hover:text-slate-900'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              </section>

              {/* Video List View with Per-File Thumbnails */}
              {loadError ? (
                <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-6 text-sm text-red-800">
                  {loadError}
                </div>
              ) : loadingVideos ? (
                <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
                  {[1, 2, 3].map((n) => (
                    <div key={n} className="p-4 flex items-center gap-4">
                      <div className="w-40 aspect-video rounded-lg bg-slate-100 animate-pulse shrink-0" />
                      <div className="flex-1 space-y-2">
                        <div className="h-4 w-2/3 bg-slate-100 rounded animate-pulse" />
                        <div className="h-3 w-1/2 bg-slate-100 rounded animate-pulse" />
                      </div>
                    </div>
                  ))}
                </div>
              ) : filteredVideos.length === 0 ? (
                <div className="bg-white border border-slate-200 rounded-xl p-12 text-center space-y-3">
                  <p className="text-base font-medium text-slate-900">ไม่พบวิดีโอที่ตรงกับเงื่อนไข</p>
                  <p className="text-sm text-slate-500">
                    อัปโหลดไฟล์วิดีโอใหม่เข้าสู่คลังหรือปรับตัวกรองการค้นหา
                  </p>
                  <button
                    type="button"
                    onClick={() => setUploadOpen(true)}
                    className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
                  >
                    อัปโหลดวิดีโอแรก
                  </button>
                </div>
              ) : (
                <section
                  data-testid="video-list-view"
                  aria-label="รายการไฟล์วิดีโอในคลัง"
                  className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 overflow-hidden"
                >
                  {filteredVideos.map((video) => {
                    const share = shares[video.shareId];
                    const readyCount = QUALITY_TIERS.filter(
                      (t) => video.renditions[t]?.status === 'completed',
                    ).length;
                    const isActiveSample = samplePreviewVideo?.videoId === video.videoId;

                    return (
                      <article
                        key={video.videoId}
                        className={`p-2.5 sm:p-3 flex items-start sm:items-center gap-2.5 sm:gap-3.5 transition-colors ${
                          isActiveSample ? 'bg-blue-50/50' : 'hover:bg-slate-50/80'
                        }`}
                      >
                        <div className="relative w-24 sm:w-28 aspect-video rounded-md bg-slate-100 overflow-hidden shrink-0 border border-slate-200/80">
                          <VideoThumbnail src={video.thumbnailUrl} alt={video.title} />
                          <span className="absolute bottom-1 right-1 px-1 py-px rounded bg-black/75 text-white text-[9px] font-mono tabular-nums leading-tight">
                            {formatDuration(video.durationSec)}
                          </span>
                        </div>

                        <div className="flex-1 min-w-0 flex flex-col sm:flex-row sm:items-center justify-between gap-2 sm:gap-3">
                          <div className="min-w-0 space-y-0.5">
                            <h2 className="text-xs sm:text-sm font-semibold text-slate-900 line-clamp-1">
                              {video.title}
                            </h2>

                            <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] text-slate-500 font-mono tabular-nums">
                              <span>{VISIBILITY_THAI[video.visibility]}</span>
                              {share?.hasPassword && (
                                <>
                                  <span aria-hidden="true">·</span>
                                  <span>มีรหัสผ่าน</span>
                                </>
                              )}
                              <span aria-hidden="true">·</span>
                              <span>{video.extension}</span>
                              <span aria-hidden="true">·</span>
                              <span>{formatBytes(video.originalSizeBytes)}</span>
                              <span aria-hidden="true">·</span>
                              <span>{(video.viewCount ?? 0).toLocaleString()} รับชม</span>
                            </div>

                            <div className="text-[11px] text-slate-500 font-mono tabular-nums truncate">
                              {video.transcodeStatus === 'completed'
                                ? 'พร้อมสตรีม 4 ระดับ (360p–1080p)'
                                : `กำลังแปลง ${video.overallProgress}% (${readyCount}/4 ระดับ)`}
                            </div>
                          </div>

                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleSelectLibraryVideo(video)}
                              aria-label={`เล่นวิดีโอ ${video.title}`}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium rounded-md transition-colors whitespace-nowrap ${
                                isActiveSample
                                  ? 'text-white bg-blue-600 hover:bg-blue-700'
                                  : 'text-white bg-slate-900 hover:bg-slate-800'
                              }`}
                            >
                              <Play className="w-3 h-3" />
                              {isActiveSample ? 'กำลังเล่น' : 'เล่นวิดีโอ'}
                            </button>

                            <button
                              type="button"
                              onClick={() => setSharingVideo(video)}
                              aria-label={`จัดการแชร์และสิทธิ์ ${video.title}`}
                              className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors whitespace-nowrap"
                            >
                              <Share2 className="w-3 h-3" />
                              แชร์และสิทธิ์
                            </button>

                            <button
                              type="button"
                              onClick={() => void handleDeleteVideo(video)}
                              aria-label={`ลบวิดีโอ ${video.title}`}
                              className="p-1.5 text-slate-500 hover:text-red-600 hover:bg-red-50 rounded-md transition-colors"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>
                      </article>
                    );
                  })}
                </section>
              )}
            </>
          )}

          {section === 'queue' && (
            <TranscodeQueueView
              videos={videos}
              onPlayVideo={(v) => setPlayingVideo(v)}
              onTriggerDemoIngest={() => void handleTriggerDemoIngest()}
            />
          )}

          {section === 'analytics' && (
            <AnalyticsDashboardView
              ownerId={currentUser?.uid || ''}
              videos={videos}
              onPlayVideo={(v) => setPlayingVideo(v)}
            />
          )}

          {section === 'shares' && (
            <div className="space-y-6">
              <div>
                <h2 className="text-xl font-semibold text-slate-900">
                  จัดการสิทธิ์และการแชร์ลิงก์ที่ปลอดภัย
                </h2>
                <p className="text-sm text-slate-600 mt-1">
                  กำหนดสิทธิ์การมองเห็น ตั้งรหัสผ่านก่อนรับชม และกำหนดวันหมดอายุของแต่ละลิงก์
                </p>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-xs font-medium text-slate-500 border-b border-slate-200 bg-slate-50">
                      <th className="py-3 px-4">วิดีโอ</th>
                      <th className="py-3 px-4">สิทธิ์การมองเห็น</th>
                      <th className="py-3 px-4">รหัสผ่าน</th>
                      <th className="py-3 px-4">วันหมดอายุ</th>
                      <th className="py-3 px-4 text-right">จัดการ</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {videos.map((video) => {
                      const share = shares[video.shareId];
                      return (
                        <tr key={video.videoId} className="hover:bg-slate-50">
                          <td className="py-3 px-4 font-medium text-slate-900 max-w-xs truncate">
                            {video.title}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {VISIBILITY_THAI[share?.visibility || video.visibility]}
                            {share?.visibility === 'restricted' &&
                              ` (${share.allowedEmails.length} บัญชี)`}
                          </td>
                          <td className="py-3 px-4 text-slate-700 whitespace-nowrap">
                            {share?.hasPassword ? (
                              <span className="inline-flex items-center gap-1 text-slate-900 font-medium">
                                <Lock className="w-3.5 h-3.5 text-blue-600" />
                                เปิดรหัสผ่าน
                              </span>
                            ) : (
                              'ไม่ใช้รหัสผ่าน'
                            )}
                          </td>
                          <td className="py-3 px-4 font-mono tabular-nums text-slate-600 whitespace-nowrap">
                            {share?.expiresAtMs
                              ? new Date(share.expiresAtMs).toLocaleString('th-TH')
                              : 'ไม่หมดอายุ'}
                          </td>
                          <td className="py-3 px-4 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-2">
                              <button
                                type="button"
                                onClick={() => setSharingVideo(video)}
                                aria-label={`แก้ไขสิทธิ์แชร์ ${video.title}`}
                                className="px-3 py-1.5 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                              >
                                ตั้งค่าสิทธิ์
                              </button>
                              <button
                                type="button"
                                onClick={() => openSharePreview(video.shareId)}
                                aria-label={`เปิดหน้าลิงก์แชร์ ${video.title}`}
                                className="px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 hover:bg-blue-100 rounded-md transition-colors"
                              >
                                เปิดลิงก์
                              </button>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {section === 'profile' && (
            <RemoteProfileView
              user={currentUser}
              profile={remoteProfile}
              videos={videos}
              firestoreConnected={firestoreConnected}
              onSignIn={handleSignIn}
              onSignOut={handleSignOut}
              onSaveProfile={handleSaveProfile}
            />
          )}
        </main>
      </div>

      <UploadModal
        isOpen={uploadOpen}
        ownerId={currentUser?.uid || 'demo_creator'}
        defaultVisibility={remoteProfile?.defaultVisibility || 'private'}
        onClose={() => setUploadOpen(false)}
        onUploaded={handleUploaded}
      />

      <Jw6VideoPlayer
        video={playingVideo}
        initialMode={remoteProfile?.defaultAbrMode || 'auto'}
        onClose={() => setPlayingVideo(null)}
      />

      <ShareAccessModal
        isOpen={Boolean(sharingVideo)}
        video={sharingVideo}
        share={sharingVideo ? shares[sharingVideo.shareId] || null : null}
        onClose={() => setSharingVideo(null)}
        onSaved={handleShareSaved}
        onPreviewShare={openSharePreview}
      />
    </div>
  );
}
