import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Maximize2,
  Minimize2,
  Pause,
  Play,
  SlidersHorizontal,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import { selectAbrTier, TIER_SPECS, type AbrMode } from '../lib/abrEngine';
import {
  QUALITY_TIERS,
  formatBytes,
  formatDuration,
  type QualityTier,
} from '../lib/vaultValidation';
import type { VideoRecord } from '../types/vault';

interface Jw6VideoPlayerProps {
  video: VideoRecord | null;
  initialMode?: AbrMode;
  inline?: boolean;
  deferViewUntilPlay?: boolean;
  viewSource?: 'direct' | 'share';
  fullWidth?: boolean;
  headerBadge?: string;
  onClose?: () => void;
}

type NetworkSimProfile = 'real' | 'slow3g' | '4g' | 'fiber';

const NETWORK_PROFILES: Record<NetworkSimProfile, { label: string; kbps: number | null }> = {
  real: { label: 'วัดจริงจากเครือข่าย', kbps: null },
  slow3g: { label: '3G (550 kbps)', kbps: 550 },
  '4g': { label: '4G (2,200 kbps)', kbps: 2200 },
  fiber: { label: 'Fiber (12,000 kbps)', kbps: 12000 },
};

const TIER_LABELS: Record<QualityTier, string> = {
  '360p': '360p',
  '480p': '480p',
  '720p': '720p HD',
  '1080p': '1080p Full HD',
};

export function Jw6VideoPlayer({
  video,
  initialMode = 'auto',
  inline = false,
  deferViewUntilPlay = false,
  viewSource,
  fullWidth = false,
  headerBadge,
  onClose,
}: Jw6VideoPlayerProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const railRef = useRef<HTMLDivElement | null>(null);
  const pendingSeekRef = useRef<{ time: number; shouldPlay: boolean } | null>(null);
  const viewRecordedForVideoRef = useRef<string | null>(null);

  const availableTiers = useMemo<QualityTier[]>(() => {
    if (!video) return [];
    return QUALITY_TIERS.filter((t) => video.renditions[t]?.status === 'completed');
  }, [video]);

  const [abrMode, setAbrMode] = useState<AbrMode>(initialMode);
  const [networkProfile, setNetworkProfile] = useState<NetworkSimProfile>('real');
  const [activeTier, setActiveTier] = useState<QualityTier>('720p');
  const [measuredBandwidthKbps, setMeasuredBandwidthKbps] = useState<number>(6800);
  const [bufferAheadSec, setBufferAheadSec] = useState<number>(4.5);
  const [decisionNote, setDecisionNote] = useState<string>('JW6 Auto ABR พร้อมสตรีม');
  const [isPlaying, setIsPlaying] = useState(false);
  const [isMuted, setIsMuted] = useState(false);
  const [volume, setVolume] = useState(1);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [bufferedPercent, setBufferedPercent] = useState(0);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [qualityMenuOpen, setQualityMenuOpen] = useState(false);
  const [controlsVisible, setControlsVisible] = useState(true);
  const [hoverTime, setHoverTime] = useState<{ time: number; pct: number } | null>(null);

  const recordStreamView = useCallback(
    (targetVideoId: string, tier: QualityTier) => {
      if (viewRecordedForVideoRef.current === targetVideoId) return;
      viewRecordedForVideoRef.current = targetVideoId;
      const source = viewSource || (inline ? 'share' : 'direct');
      void fetch(`/api/videos/${encodeURIComponent(targetVideoId)}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          source,
          tier,
        }),
      }).catch(() => {});
    },
    [inline, viewSource],
  );

  // Reset active tier when video changes and optionally record a view event
  useEffect(() => {
    if (!video) return;
    setAbrMode(initialMode);
    const defaultTier = availableTiers.includes('720p')
      ? '720p'
      : availableTiers[availableTiers.length - 1] || '360p';
    setActiveTier(defaultTier);
    setCurrentTime(0);
    setBufferedPercent(0);
    setIsPlaying(false);
    setQualityMenuOpen(false);
    viewRecordedForVideoRef.current = null;

    if (!deferViewUntilPlay) {
      recordStreamView(video.videoId, defaultTier);
    }
  }, [video?.videoId, deferViewUntilPlay]);

  // Measure throughput via lightweight Range probe or simulated network profile
  useEffect(() => {
    if (!video || availableTiers.length === 0) return;
    let cancelled = false;

    const sampleThroughput = async () => {
      if (networkProfile !== 'real') {
        const simulated = NETWORK_PROFILES[networkProfile].kbps ?? 6500;
        setMeasuredBandwidthKbps(simulated);
        return;
      }

      const navConn = (navigator as unknown as { connection?: { downlink?: number } }).connection;
      if (navConn && typeof navConn.downlink === 'number' && navConn.downlink > 0) {
        setMeasuredBandwidthKbps(Math.round(navConn.downlink * 1000));
        return;
      }

      const probeTier = availableTiers[0];
      const start = performance.now();
      try {
        const res = await fetch(`/api/stream/${video.videoId}/${probeTier}`, {
          headers: { Range: 'bytes=0-32767' },
        });
        const buf = await res.arrayBuffer();
        const elapsedSec = Math.max(0.005, (performance.now() - start) / 1000);
        const kbps = Math.min(25000, Math.max(450, Math.round((buf.byteLength * 8) / elapsedSec / 1000)));
        if (!cancelled) setMeasuredBandwidthKbps(kbps);
      } catch {
        // Keep last valid measurement
      }
    };

    void sampleThroughput();
    const timer = window.setInterval(() => {
      void sampleThroughput();
    }, 3500);

    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [video?.videoId, networkProfile, availableTiers.join(',')]);

  // Evaluate ABR quality tier inside JW6 player
  useEffect(() => {
    if (!video || availableTiers.length === 0) return;
    const tierBitrates: Partial<Record<QualityTier, number>> = {};
    for (const t of availableTiers) {
      tierBitrates[t] = video.renditions[t].bitrateKbps;
    }

    const decision = selectAbrTier({
      mode: abrMode,
      measuredBandwidthKbps,
      bufferAheadSec,
      currentTier: activeTier,
      availableTiers,
      tierBitratesKbps: tierBitrates,
    });

    setDecisionNote(decision.reason);
    if (decision.selectedTier !== activeTier) {
      const el = videoRef.current;
      if (el) {
        pendingSeekRef.current = {
          time: el.currentTime || 0,
          shouldPlay: !el.paused,
        };
      }
      setActiveTier(decision.selectedTier);
    }
  }, [abrMode, measuredBandwidthKbps, bufferAheadSec, availableTiers.join(',')]);

  // Fullscreen listener
  useEffect(() => {
    const onFsChange = () => {
      setIsFullscreen(Boolean(document.fullscreenElement));
    };
    document.addEventListener('fullscreenchange', onFsChange);
    return () => document.removeEventListener('fullscreenchange', onFsChange);
  }, []);

  const togglePlay = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    if (el.paused) {
      void el.play().catch(() => {});
    } else {
      el.pause();
    }
  }, []);

  const toggleMute = useCallback(() => {
    const el = videoRef.current;
    if (!el) return;
    el.muted = !el.muted;
    setIsMuted(el.muted);
  }, []);

  const toggleFullscreen = useCallback(async () => {
    const host = containerRef.current;
    if (!host) return;
    try {
      if (document.fullscreenElement) {
        await document.exitFullscreen();
      } else {
        await host.requestFullscreen();
      }
    } catch {
      // Ignore fullscreen denial in restricted iframes
    }
  }, []);

  // Keyboard shortcuts while player is active
  useEffect(() => {
    if (!video) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && (target.tagName === 'INPUT' || target.tagName === 'SELECT' || target.tagName === 'TEXTAREA')) {
        return;
      }
      if (e.key === ' ' || e.key.toLowerCase() === 'k') {
        e.preventDefault();
        togglePlay();
      } else if (e.key.toLowerCase() === 'm') {
        e.preventDefault();
        toggleMute();
      } else if (e.key.toLowerCase() === 'f') {
        e.preventDefault();
        void toggleFullscreen();
      } else if (e.key === 'ArrowRight' && videoRef.current) {
        e.preventDefault();
        const maxDur = videoRef.current.duration || video.durationSec;
        videoRef.current.currentTime = Math.min(maxDur, videoRef.current.currentTime + 5);
      } else if (e.key === 'ArrowLeft' && videoRef.current) {
        e.preventDefault();
        videoRef.current.currentTime = Math.max(0, videoRef.current.currentTime - 5);
      } else if (e.key === 'Escape' && !inline && onClose && !document.fullscreenElement) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [video, inline, onClose, togglePlay, toggleMute, toggleFullscreen]);

  if (!video) return null;

  const totalDuration = duration || video.durationSec || 8;
  const progressPct = totalDuration > 0 ? Math.min(100, Math.max(0, (currentTime / totalDuration) * 100)) : 0;
  const activeRendition = video.renditions[activeTier];
  const streamSrc = availableTiers.includes(activeTier)
    ? `/api/stream/${video.videoId}/${activeTier}`
    : '';

  const handleLoadedMetadata = () => {
    const el = videoRef.current;
    if (!el) return;
    setDuration(el.duration || video.durationSec);
    el.volume = volume;
    el.muted = isMuted;
    if (pendingSeekRef.current) {
      const { time, shouldPlay } = pendingSeekRef.current;
      pendingSeekRef.current = null;
      if (time > 0 && time < (el.duration || video.durationSec)) {
        el.currentTime = time;
      }
      if (shouldPlay) {
        void el.play().catch(() => {});
      }
    }
  };

  const handleTimeUpdate = () => {
    const el = videoRef.current;
    if (!el) return;
    setCurrentTime(el.currentTime);
    const dur = el.duration || video.durationSec || 1;
    let ahead = 0;
    let maxEnd = 0;
    for (let i = 0; i < el.buffered.length; i += 1) {
      const start = el.buffered.start(i);
      const end = el.buffered.end(i);
      if (end > maxEnd) maxEnd = end;
      if (start <= el.currentTime && el.currentTime <= end) {
        ahead = end - el.currentTime;
      }
    }
    setBufferedPercent(Math.min(100, Math.round((maxEnd / dur) * 100)));
    setBufferAheadSec(Math.max(1.8, Math.round(ahead * 10) / 10));
  };

  const handleSeekClick = (clientX: number) => {
    const rail = railRef.current;
    const el = videoRef.current;
    if (!rail || !el) return;
    const rect = rail.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    const nextTime = pct * totalDuration;
    el.currentTime = nextTime;
    setCurrentTime(nextTime);
  };

  const handleRailMouseMove = (clientX: number) => {
    const rail = railRef.current;
    if (!rail) return;
    const rect = rail.getBoundingClientRect();
    const pct = Math.min(1, Math.max(0, (clientX - rect.left) / rect.width));
    setHoverTime({ time: pct * totalDuration, pct: pct * 100 });
  };

  const playerStateClass = isPlaying ? 'jw-state-playing' : 'jw-state-paused';

  const content = (
    <div
      className={`bg-white border border-slate-200 rounded-xl overflow-hidden w-full ${
        fullWidth ? 'max-w-2xl shadow-sm' : 'max-w-5xl mx-auto shadow-xl'
      }`}
    >
      {/* Slim Header Bar */}
      <div className="px-3.5 sm:px-4 py-2 sm:py-2.5 border-b border-slate-200 flex items-center justify-between gap-3 bg-white">
        <div className="min-w-0">
          <div className="text-[11px] text-slate-500 font-mono tabular-nums flex items-center gap-1.5">
            <span className="font-semibold text-slate-800 truncate">
              {headerBadge || 'JW Player 6 (JW6)'}
            </span>
            <span aria-hidden="true">·</span>
            <span className="truncate">{video.originalFileName}</span>
          </div>
          <h2 className="text-xs sm:text-sm font-semibold text-slate-900 truncate mt-0.5">
            {video.title}
          </h2>
        </div>
        {!inline && onClose && (
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดเครื่องเล่น JW6"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors shrink-0"
          >
            <X className="w-5 h-5" />
          </button>
        )}
      </div>

      {/* JW6 Unified Player Container (.jwplayer) */}
      <div
        ref={containerRef}
        data-player="jw6"
        className={`jwplayer ${playerStateClass} relative aspect-video w-full ${
          fullWidth ? 'max-h-[340px]' : ''
        } bg-black select-none group overflow-hidden`}
        onMouseEnter={() => setControlsVisible(true)}
        onMouseMove={() => setControlsVisible(true)}
        onMouseLeave={() => {
          if (isPlaying && !qualityMenuOpen) setControlsVisible(false);
        }}
      >
        {streamSrc ? (
          <video
            ref={videoRef}
            src={streamSrc}
            poster={video.thumbnailUrl}
            playsInline
            preload="metadata"
            onClick={() => {
              setQualityMenuOpen(false);
              togglePlay();
            }}
            onLoadedMetadata={handleLoadedMetadata}
            onTimeUpdate={handleTimeUpdate}
            onPlay={() => {
              setIsPlaying(true);
              recordStreamView(video.videoId, activeTier);
            }}
            onPause={() => setIsPlaying(false)}
            onEnded={() => setIsPlaying(false)}
            className="w-full h-full object-contain cursor-pointer"
          />
        ) : (
          <div className="w-full h-full flex items-center justify-center text-center text-slate-300 p-6">
            <div className="space-y-2">
              <p className="text-base font-medium">กำลังแปลงไฟล์ระดับเริ่มต้นในเบื้องหลัง</p>
              <p className="text-xs text-slate-400 font-mono tabular-nums">
                ความคืบหน้าปัจจุบัน {video.overallProgress}% — เมื่อ 360p เสร็จ JW6 จะเริ่มเล่นได้ทันที
              </p>
            </div>
          </div>
        )}

        {/* JW6 Center Display Icon Overlay (Visible when paused / idle) */}
        {streamSrc && !isPlaying && (
          <button
            type="button"
            onClick={togglePlay}
            aria-label="เริ่มเล่นวิดีโอด้วย JW6"
            className="jw-display-icon-container absolute inset-0 m-auto w-16 h-16 rounded-lg bg-black/70 border border-white/25 flex items-center justify-center text-white hover:bg-black/85 hover:scale-105 transition-all cursor-pointer shadow-lg"
          >
            <Play className="w-7 h-7 fill-white translate-x-0.5" />
          </button>
        )}

        {/* JW6 Top-Right Watermark Badge */}
        <div className="pointer-events-none absolute top-3 right-3 px-2 py-0.5 rounded bg-black/60 border border-white/15 text-[11px] font-mono font-semibold text-white/90 tracking-wide">
          JW6 · {activeTier}
        </div>

        {/* JW6 Quality & Network Popover Menu */}
        {qualityMenuOpen && streamSrc && (
          <div
            role="menu"
            aria-label="ตั้งค่าความคมชัด JW6"
            className="absolute right-3 bottom-14 z-20 w-56 rounded-md bg-zinc-900/95 border border-zinc-700 text-zinc-100 shadow-2xl p-2 space-y-1 text-xs"
          >
            <div className="px-2 py-1 text-[11px] font-semibold text-zinc-400 uppercase tracking-wider border-b border-zinc-800">
              ความคมชัด (JW6 ABR)
            </div>
            <button
              type="button"
              role="menuitemradio"
              aria-checked={abrMode === 'auto'}
              onClick={() => {
                setAbrMode('auto');
                setQualityMenuOpen(false);
              }}
              className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left transition-colors ${
                abrMode === 'auto' ? 'bg-red-600 text-white font-medium' : 'hover:bg-zinc-800 text-zinc-200'
              }`}
            >
              <span>Auto ({activeTier})</span>
              <span className="font-mono text-[10px] opacity-80">ABR</span>
            </button>
            {[...QUALITY_TIERS].reverse().map((tier) => {
              const ready = availableTiers.includes(tier);
              const selected = abrMode === tier;
              return (
                <button
                  key={tier}
                  type="button"
                  role="menuitemradio"
                  aria-checked={selected}
                  disabled={!ready}
                  onClick={() => {
                    setAbrMode(tier);
                    setQualityMenuOpen(false);
                  }}
                  className={`w-full flex items-center justify-between px-2.5 py-1.5 rounded text-left transition-colors ${
                    selected
                      ? 'bg-red-600 text-white font-medium'
                      : ready
                        ? 'hover:bg-zinc-800 text-zinc-200'
                        : 'text-zinc-500 cursor-not-allowed'
                  }`}
                >
                  <span>{TIER_LABELS[tier]}</span>
                  <span className="font-mono text-[10px] opacity-80">
                    {ready ? `${video.renditions[tier].bitrateKbps}k` : 'รอแปลง'}
                  </span>
                </button>
              );
            })}

            <div className="pt-1.5 mt-1.5 border-t border-zinc-800 px-2 pb-1 space-y-1">
              <label htmlFor="jw6-network-profile" className="block text-[11px] text-zinc-400">
                จำลองเครือข่าย:
              </label>
              <select
                id="jw6-network-profile"
                value={networkProfile}
                onChange={(e) => setNetworkProfile(e.target.value as NetworkSimProfile)}
                className="w-full px-2 py-1 text-xs bg-zinc-800 border border-zinc-700 text-zinc-100 rounded focus:outline-none focus:ring-1 focus:ring-red-500"
              >
                {Object.entries(NETWORK_PROFILES).map(([key, item]) => (
                  <option key={key} value={key}>
                    {item.label}
                  </option>
                ))}
              </select>
            </div>
          </div>
        )}

        {/* JW6 Docked Control Bar (jw-controlbar) */}
        {streamSrc && (
          <div
            className={`jw-controlbar absolute inset-x-0 bottom-0 px-3 py-2 bg-gradient-to-t from-black/95 via-zinc-900/90 to-zinc-900/80 border-t border-white/10 text-white flex items-center gap-2.5 transition-opacity duration-200 ${
              controlsVisible || !isPlaying || qualityMenuOpen ? 'opacity-100' : 'opacity-0 pointer-events-none'
            }`}
          >
            {/* Play / Pause */}
            <button
              type="button"
              onClick={togglePlay}
              aria-label={isPlaying ? 'หยุดเล่นชั่วคราว' : 'เล่นวิดีโอ'}
              className="p-1.5 rounded hover:bg-white/15 transition-colors shrink-0"
            >
              {isPlaying ? <Pause className="w-4 h-4 fill-white" /> : <Play className="w-4 h-4 fill-white" />}
            </button>

            {/* Elapsed Time */}
            <span className="text-xs font-mono tabular-nums text-zinc-200 whitespace-nowrap shrink-0">
              {formatDuration(currentTime)}
            </span>

            {/* JW6 Scrubber Rail */}
            <div
              ref={railRef}
              role="slider"
              aria-label="แถบเวลาวิดีโอ JW6"
              aria-valuemin={0}
              aria-valuemax={Math.round(totalDuration)}
              aria-valuenow={Math.round(currentTime)}
              tabIndex={0}
              onClick={(e) => handleSeekClick(e.clientX)}
              onMouseMove={(e) => handleRailMouseMove(e.clientX)}
              onMouseLeave={() => setHoverTime(null)}
              className="relative flex-1 h-5 flex items-center cursor-pointer group/rail"
            >
              {hoverTime && (
                <div
                  style={{ left: `${hoverTime.pct}%` }}
                  className="absolute -top-7 -translate-x-1/2 px-1.5 py-0.5 rounded bg-zinc-950 border border-zinc-700 text-[10px] font-mono tabular-nums text-white pointer-events-none"
                >
                  {formatDuration(hoverTime.time)}
                </div>
              )}
              <div className="w-full h-1.5 bg-white/20 rounded-full relative overflow-hidden group-hover/rail:h-2 transition-all">
                <div
                  className="absolute inset-y-0 left-0 bg-white/35 rounded-full"
                  style={{ width: `${bufferedPercent}%` }}
                />
                <div
                  className="absolute inset-y-0 left-0 bg-red-600 rounded-full"
                  style={{ width: `${progressPct}%` }}
                />
              </div>
              <div
                className="w-3 h-3 rounded-full bg-white shadow absolute top-1/2 -translate-y-1/2 -translate-x-1/2 opacity-0 group-hover/rail:opacity-100 transition-opacity pointer-events-none"
                style={{ left: `${progressPct}%` }}
              />
            </div>

            {/* Total Duration */}
            <span className="text-xs font-mono tabular-nums text-zinc-300 whitespace-nowrap shrink-0">
              {formatDuration(totalDuration)}
            </span>

            {/* Volume Mute + Compact Slider */}
            <div className="flex items-center gap-1.5 shrink-0">
              <button
                type="button"
                onClick={toggleMute}
                aria-label={isMuted ? 'เปิดเสียง' : 'ปิดเสียง'}
                className="p-1.5 rounded hover:bg-white/15 transition-colors"
              >
                {isMuted || volume === 0 ? <VolumeX className="w-4 h-4" /> : <Volume2 className="w-4 h-4" />}
              </button>
              <input
                type="range"
                aria-label="ระดับเสียง JW6"
                min={0}
                max={1}
                step={0.05}
                value={isMuted ? 0 : volume}
                onChange={(e) => {
                  const nextVol = Number.parseFloat(e.target.value);
                  setVolume(nextVol);
                  if (videoRef.current) {
                    videoRef.current.volume = nextVol;
                    videoRef.current.muted = nextVol === 0;
                  }
                  setIsMuted(nextVol === 0);
                }}
                className="hidden sm:block w-14 accent-red-600 cursor-pointer"
              />
            </div>

            {/* HD Quality Menu Trigger */}
            <button
              type="button"
              onClick={() => setQualityMenuOpen((v) => !v)}
              aria-label="เลือกความคมชัด JW6"
              aria-expanded={qualityMenuOpen}
              className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-mono font-semibold transition-colors shrink-0 ${
                qualityMenuOpen ? 'bg-red-600 text-white' : 'bg-white/10 hover:bg-white/20 text-zinc-100'
              }`}
            >
              <SlidersHorizontal className="w-3.5 h-3.5" />
              <span>{abrMode === 'auto' ? `HD ${activeTier}` : activeTier}</span>
            </button>

            {/* Fullscreen Toggle */}
            <button
              type="button"
              onClick={() => void toggleFullscreen()}
              aria-label={isFullscreen ? 'ออกจากเต็มหน้าจอ' : 'เต็มหน้าจอ'}
              className="p-1.5 rounded hover:bg-white/15 transition-colors shrink-0"
            >
              {isFullscreen ? <Minimize2 className="w-4 h-4" /> : <Maximize2 className="w-4 h-4" />}
            </button>
          </div>
        )}
      </div>

      {/* Single Clean JW6 Stream Info Line */}
      <div className="px-5 py-2.5 bg-slate-50 border-t border-slate-200 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600 font-mono tabular-nums">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-semibold text-slate-800">JW Player 6</span>
          <span aria-hidden="true">·</span>
          <span>
            {activeTier} ({activeRendition?.width || TIER_SPECS[activeTier].width}×
            {activeRendition?.height || TIER_SPECS[activeTier].height})
          </span>
          <span aria-hidden="true">·</span>
          <span>
            {activeRendition?.bitrateKbps || TIER_SPECS[activeTier].targetBitrateKbps} kbps (
            {formatBytes(activeRendition?.fileSizeBytes || 0)})
          </span>
        </div>
        <div className="text-slate-500 truncate max-w-md" title={decisionNote}>
          {measuredBandwidthKbps.toLocaleString()} kbps · บัฟเฟอร์ {bufferAheadSec.toFixed(1)}s · {decisionNote}
        </div>
      </div>
    </div>
  );

  if (inline) return content;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/80 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-label={`เครื่องเล่นวิดีโอ JW6 ${video.title}`}
    >
      {content}
    </div>
  );
}
