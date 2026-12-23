import crypto from 'node:crypto';
import { execFile, spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import express from 'express';
import multer from 'multer';
import { createServer as createViteServer } from 'vite';
import {
  BLUEPRINT_CONSTRAINTS,
  QUALITY_TIERS,
  evaluateShareAccess,
  hasValidVideoMagicBytes,
  normalizeAllowedEmails,
  validateRemoteVideoUrl,
  validateVideoFileClient,
  type QualityTier,
  type ShareVisibility,
} from './src/lib/vaultValidation.ts';
import { resolveAndDownloadRemoteVideo } from './src/lib/serverRemoteIngest.ts';
import { TIER_SPECS } from './src/lib/abrEngine.ts';
import type {
  AnalyticsDashboardData,
  DailyViewPoint,
  RenditionRecord,
  SharePolicyRecord,
  VideoAnalyticsSummary,
  VideoRecord,
} from './src/types/vault.ts';

const execFileAsync = promisify(execFile);

const ROOT_DIR = process.cwd();
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');
const MEDIA_DIR = path.join(ROOT_DIR, 'public', 'media');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const STORE_PATH = path.join(DATA_DIR, 'vault-store.json');

fs.mkdirSync(UPLOADS_DIR, { recursive: true });
fs.mkdirSync(MEDIA_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });

interface InternalShareRecord extends SharePolicyRecord {
  passwordHash?: string;
}

interface ViewEventRecord {
  videoId: string;
  date: string;
  source: 'direct' | 'share';
  tier: QualityTier;
  timestampMs: number;
}

interface VaultStore {
  videos: Record<string, VideoRecord>;
  shares: Record<string, InternalShareRecord>;
  viewEvents: ViewEventRecord[];
}

const DEFAULT_THUMBNAILS = {
  mountain: '/src/assets/images/thumb_mountain_aerial_1797587806763.jpg',
  studio: '/src/assets/images/thumb_studio_color_grade_1797587809398.jpg',
  city: '/src/assets/images/thumb_night_city_timelapse_1797587809315.jpg',
};

function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString('hex');
  const derived = crypto.scryptSync(password, salt, 32).toString('hex');
  return `${salt}:${derived}`;
}

function verifyPasswordHash(password: string, storedHash: string): boolean {
  const parts = storedHash.split(':');
  if (parts.length !== 2) return false;
  const [salt, hexKey] = parts;
  const derived = crypto.scryptSync(password, salt, 32);
  const expected = Buffer.from(hexKey, 'hex');
  if (derived.length !== expected.length) return false;
  return crypto.timingSafeEqual(derived, expected);
}

function loadStore(): VaultStore {
  try {
    if (fs.existsSync(STORE_PATH)) {
      const raw = fs.readFileSync(STORE_PATH, 'utf8');
      const parsed = JSON.parse(raw) as Partial<VaultStore>;
      return {
        videos: parsed.videos || {},
        shares: parsed.shares || {},
        viewEvents: Array.isArray(parsed.viewEvents) ? parsed.viewEvents : [],
      };
    }
  } catch {
    // Fall back to fresh store
  }
  return { videos: {}, shares: {}, viewEvents: [] };
}

const store: VaultStore = loadStore();

function formatDateKey(tsMs: number): string {
  const d = new Date(tsMs);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function formatThaiShortDate(dateKey: string): string {
  const [, m, d] = dateKey.split('-');
  return `${Number(d)}/${Number(m)}`;
}

function seedAnalyticsHistoryIfEmpty(): void {
  if (store.viewEvents.length > 0) return;
  const now = Date.now();
  const dayMs = 86_400_000;
  const seededPattern: Array<{
    videoId: string;
    dailyCounts: number[];
    shareRatio: number;
    tiers: QualityTier[];
  }> = [
    {
      videoId: 'vid_aerial_chiangmai',
      dailyCounts: [18, 24, 31, 29, 44, 52, 61],
      shareRatio: 0.65,
      tiers: ['1080p', '1080p', '720p', '720p', '480p'],
    },
    {
      videoId: 'vid_color_suite_reel',
      dailyCounts: [12, 16, 19, 25, 22, 30, 38],
      shareRatio: 0.55,
      tiers: ['1080p', '720p', '720p', '480p'],
    },
    {
      videoId: 'vid_bangkok_expressway',
      dailyCounts: [9, 14, 15, 18, 26, 29, 34],
      shareRatio: 0.4,
      tiers: ['720p', '720p', '480p', '360p'],
    },
  ];

  for (const item of seededPattern) {
    item.dailyCounts.forEach((count, idx) => {
      const daysAgo = item.dailyCounts.length - 1 - idx;
      const baseTs = now - daysAgo * dayMs;
      const dateKey = formatDateKey(baseTs);
      for (let i = 0; i < count; i += 1) {
        const isShare = i / count < item.shareRatio;
        const tier = item.tiers[(i + idx) % item.tiers.length];
        store.viewEvents.push({
          videoId: item.videoId,
          date: dateKey,
          source: isShare ? 'share' : 'direct',
          tier,
          timestampMs: baseTs - i * 1000,
        });
      }
    });
  }
}

seedAnalyticsHistoryIfEmpty();

function persistStore(): void {
  fs.writeFileSync(STORE_PATH, JSON.stringify(store, null, 2), 'utf8');
}

function stripShareSecret(share: InternalShareRecord): SharePolicyRecord {
  const { passwordHash: _ignored, ...safe } = share;
  return safe;
}

function makeInitialRenditions(videoId: string, ownerId: string): Record<QualityTier, RenditionRecord> {
  const now = Date.now();
  return {
    '360p': {
      tier: '360p',
      videoId,
      ownerId,
      status: 'queued',
      progress: 0,
      bitrateKbps: 0,
      fileSizeBytes: 0,
      width: TIER_SPECS['360p'].width,
      height: TIER_SPECS['360p'].height,
      streamUrl: `/api/stream/${videoId}/360p`,
      updatedAtMs: now,
    },
    '480p': {
      tier: '480p',
      videoId,
      ownerId,
      status: 'queued',
      progress: 0,
      bitrateKbps: 0,
      fileSizeBytes: 0,
      width: TIER_SPECS['480p'].width,
      height: TIER_SPECS['480p'].height,
      streamUrl: `/api/stream/${videoId}/480p`,
      updatedAtMs: now,
    },
    '720p': {
      tier: '720p',
      videoId,
      ownerId,
      status: 'queued',
      progress: 0,
      bitrateKbps: 0,
      fileSizeBytes: 0,
      width: TIER_SPECS['720p'].width,
      height: TIER_SPECS['720p'].height,
      streamUrl: `/api/stream/${videoId}/720p`,
      updatedAtMs: now,
    },
    '1080p': {
      tier: '1080p',
      videoId,
      ownerId,
      status: 'queued',
      progress: 0,
      bitrateKbps: 0,
      fileSizeBytes: 0,
      width: TIER_SPECS['1080p'].width,
      height: TIER_SPECS['1080p'].height,
      streamUrl: `/api/stream/${videoId}/1080p`,
      updatedAtMs: now,
    },
  };
}

async function probeVideoMetadata(filePath: string): Promise<{
  durationSec: number;
  width: number;
  height: number;
  bitrateKbps: number;
}> {
  try {
    const { stdout } = await execFileAsync('ffprobe', [
      '-v',
      'error',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=width,height,bit_rate:format=duration,bit_rate',
      '-of',
      'json',
      filePath,
    ]);
    const data = JSON.parse(stdout) as {
      streams?: Array<{ width?: number; height?: number; bit_rate?: string }>;
      format?: { duration?: string; bit_rate?: string };
    };
    const stream = data.streams?.[0] || {};
    const durationSec = Number.parseFloat(data.format?.duration || '0') || 6;
    const rawBitrate = Number.parseInt(stream.bit_rate || data.format?.bit_rate || '0', 10);
    return {
      durationSec: Math.max(1, Math.round(durationSec * 10) / 10),
      width: stream.width || 1280,
      height: stream.height || 720,
      bitrateKbps: rawBitrate > 0 ? Math.round(rawBitrate / 1000) : 1200,
    };
  } catch {
    return { durationSec: 6, width: 1280, height: 720, bitrateKbps: 1200 };
  }
}

async function transcodeTierWithProgress(
  sourcePath: string,
  outputPath: string,
  tier: QualityTier,
  durationSec: number,
  onProgress: (pct: number) => void,
): Promise<{ fileSizeBytes: number; bitrateKbps: number; width: number; height: number }> {
  const spec = TIER_SPECS[tier];
  const args = [
    '-y',
    '-i',
    sourcePath,
    '-vf',
    `scale=${spec.width}:${spec.height}:force_original_aspect_ratio=decrease,pad=${spec.width}:${spec.height}:(ow-iw)/2:(oh-ih)/2,format=yuv420p`,
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-b:v',
    `${spec.targetBitrateKbps}k`,
    '-maxrate',
    `${Math.round(spec.targetBitrateKbps * 1.25)}k`,
    '-bufsize',
    `${spec.targetBitrateKbps * 2}k`,
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    outputPath,
  ];

  await new Promise<void>((resolve, reject) => {
    const proc = spawn('ffmpeg', args);
    let buffer = '';
    proc.stdout.on('data', (chunk: Buffer) => {
      buffer += chunk.toString();
      const lines = buffer.split('\n');
      buffer = lines.pop() || '';
      for (const line of lines) {
        if (line.startsWith('out_time_us=')) {
          const us = Number.parseInt(line.slice('out_time_us='.length), 10);
          if (Number.isFinite(us) && durationSec > 0) {
            const pct = Math.min(98, Math.max(5, Math.round((us / 1_000_000 / durationSec) * 100)));
            onProgress(pct);
          }
        }
      }
    });
    proc.stderr.on('data', () => {
      // Drain stderr
    });
    proc.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`ffmpeg exited with code ${code}`));
    });
    proc.on('error', reject);
  });

  const stats = fs.statSync(outputPath);
  const probed = await probeVideoMetadata(outputPath);
  const measuredBitrate =
    probed.bitrateKbps > 0
      ? probed.bitrateKbps
      : Math.max(250, Math.round((stats.size * 8) / Math.max(1, durationSec) / 1000));

  return {
    fileSizeBytes: stats.size,
    bitrateKbps: measuredBitrate,
    width: spec.width,
    height: spec.height,
  };
}

function recomputeOverallProgress(video: VideoRecord): void {
  const tiers = QUALITY_TIERS.map((t) => video.renditions[t]);
  const sum = tiers.reduce((acc, r) => acc + r.progress, 0);
  video.overallProgress = Math.round(sum / tiers.length);
  const allDone = tiers.every((r) => r.status === 'completed');
  const anyFailed = tiers.some((r) => r.status === 'failed');
  if (allDone) video.transcodeStatus = 'completed';
  else if (anyFailed && tiers.every((r) => r.status === 'completed' || r.status === 'failed')) {
    video.transcodeStatus = 'failed';
  } else {
    video.transcodeStatus = 'processing';
  }
  video.updatedAtMs = Date.now();
}

const activeQueue: Array<{ videoId: string; sourcePath: string }> = [];
let workerBusy = false;

async function drainTranscodeQueue(): Promise<void> {
  if (workerBusy) return;
  workerBusy = true;

  while (activeQueue.length > 0) {
    const job = activeQueue.shift();
    if (!job) continue;
    const video = store.videos[job.videoId];
    if (!video) continue;

    const outDir = path.join(MEDIA_DIR, job.videoId);
    fs.mkdirSync(outDir, { recursive: true });
    video.transcodeStatus = 'processing';
    persistStore();

    for (const tier of QUALITY_TIERS) {
      const rendition = video.renditions[tier];
      rendition.status = 'processing';
      rendition.progress = 8;
      rendition.updatedAtMs = Date.now();
      recomputeOverallProgress(video);
      persistStore();

      const outPath = path.join(outDir, `${tier}.mp4`);
      try {
        const result = await transcodeTierWithProgress(
          job.sourcePath,
          outPath,
          tier,
          video.durationSec,
          (pct) => {
            rendition.progress = pct;
            rendition.updatedAtMs = Date.now();
            recomputeOverallProgress(video);
          },
        );
        rendition.status = 'completed';
        rendition.progress = 100;
        rendition.fileSizeBytes = result.fileSizeBytes;
        rendition.bitrateKbps = result.bitrateKbps;
        rendition.width = result.width;
        rendition.height = result.height;
        rendition.updatedAtMs = Date.now();
      } catch (err) {
        console.error(`Transcode failed for ${job.videoId}/${tier}:`, err);
        rendition.status = 'failed';
        rendition.progress = 0;
        rendition.updatedAtMs = Date.now();
      }
      recomputeOverallProgress(video);
      persistStore();
    }

    // Clean up raw upload after 4-tier transcoding completes
    try {
      if (fs.existsSync(job.sourcePath)) {
        fs.unlinkSync(job.sourcePath);
      }
    } catch {
      // Ignore cleanup failures
    }
  }

  workerBusy = false;
}

function enqueueTranscodeJob(videoId: string, sourcePath: string): void {
  activeQueue.push({ videoId, sourcePath });
  void drainTranscodeQueue();
}

async function generateStillMotionSource(imageRelPath: string, outputPath: string, durationSec = 8): Promise<void> {
  const absImg = path.join(ROOT_DIR, imageRelPath.replace(/^\//, ''));
  await execFileAsync('ffmpeg', [
    '-y',
    '-loop',
    '1',
    '-i',
    absImg,
    '-f',
    'lavfi',
    '-i',
    'anullsrc=channel_layout=stereo:sample_rate=44100',
    '-vf',
    "scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,drawbox=x='mod(t*240,iw)':y=ih-10:w=180:h=4:color=white@0.85:t=fill,format=yuv420p",
    '-t',
    String(durationSec),
    '-r',
    '24',
    '-c:v',
    'libx264',
    '-preset',
    'ultrafast',
    '-b:v',
    '4200k',
    '-c:a',
    'aac',
    '-b:a',
    '96k',
    '-shortest',
    '-movflags',
    '+faststart',
    outputPath,
  ]);
}

async function seedSampleMediaAsync(): Promise<void> {
  const samples: Array<{
    videoId: string;
    shareId: string;
    title: string;
    fileName: string;
    thumb: string;
    visibility: ShareVisibility;
    hasPassword?: boolean;
    password?: string;
    allowedEmails?: string[];
  }> = [
    {
      videoId: 'vid_aerial_chiangmai',
      shareId: 'shr_aerial_chiangmai',
      title: 'สารคดีมุมสูงหุบเขาและแม่น้ำยามเช้า (4K Master)',
      fileName: 'chiangmai_valley_drone_master.mp4',
      thumb: DEFAULT_THUMBNAILS.mountain,
      visibility: 'public',
    },
    {
      videoId: 'vid_color_suite_reel',
      shareId: 'shr_color_suite_reel',
      title: 'เบื้องหลังการเกรดสีภาพยนตร์ห้องตัดต่อสตูดิโอ',
      fileName: 'studio_color_grading_session.mov',
      thumb: DEFAULT_THUMBNAILS.studio,
      visibility: 'unlisted',
      hasPassword: true,
      password: 'vault2026',
    },
    {
      videoId: 'vid_bangkok_expressway',
      shareId: 'shr_bangkok_expressway',
      title: 'ไทม์แลปส์ทางด่วนกรุงเทพฯ ช่วงพลบค่ำ',
      fileName: 'bangkok_dusk_timelapse_hdr.mkv',
      thumb: DEFAULT_THUMBNAILS.city,
      visibility: 'restricted',
      allowedEmails: ['fittree.v3@gmail.com', 'editor@klangvault.studio'],
    },
  ];

  // Register sample records immediately so initial /api/videos never returns an empty flash
  const now = Date.now();
  for (const sample of samples) {
    if (!store.videos[sample.videoId]) {
      const extension = path.extname(sample.fileName).toLowerCase();
      const renditions = makeInitialRenditions(sample.videoId, 'demo_creator');
      store.videos[sample.videoId] = {
        videoId: sample.videoId,
        ownerId: 'demo_creator',
        title: sample.title,
        originalFileName: sample.fileName,
        mimeType:
          extension === '.mov'
            ? 'video/quicktime'
            : extension === '.mkv'
              ? 'video/x-matroska'
              : 'video/mp4',
        extension,
        originalSizeBytes: 5_400_000,
        durationSec: 6,
        width: 1920,
        height: 1080,
        thumbnailUrl: sample.thumb,
        transcodeStatus: 'processing',
        overallProgress: 0,
        visibility: sample.visibility,
        shareId: sample.shareId,
        renditions,
        createdAtMs: now - 3600_000,
        updatedAtMs: now,
      };
      store.shares[sample.shareId] = {
        shareId: sample.shareId,
        videoId: sample.videoId,
        ownerId: 'demo_creator',
        visibility: sample.visibility,
        hasPassword: Boolean(sample.hasPassword),
        passwordHash: sample.password ? hashPassword(sample.password) : undefined,
        expiresAtMs: 0,
        allowedEmails: sample.allowedEmails || [],
        createdAtMs: now - 3600_000,
        updatedAtMs: now,
      };
    }
  }
  persistStore();

  for (const sample of samples) {
    const mediaDir = path.join(MEDIA_DIR, sample.videoId);
    fs.mkdirSync(mediaDir, { recursive: true });
    const video = store.videos[sample.videoId];
    const check1080 = path.join(mediaDir, '1080p.mp4');

    if (!fs.existsSync(check1080)) {
      const tempSource = path.join(UPLOADS_DIR, `${sample.videoId}_master.mp4`);
      try {
        await generateStillMotionSource(sample.thumb, tempSource, 6);
        for (const tier of QUALITY_TIERS) {
          const outPath = path.join(mediaDir, `${tier}.mp4`);
          if (!fs.existsSync(outPath)) {
            video.renditions[tier].status = 'processing';
            video.renditions[tier].progress = 20;
            recomputeOverallProgress(video);
            await transcodeTierWithProgress(tempSource, outPath, tier, 6, (pct) => {
              video.renditions[tier].progress = pct;
              recomputeOverallProgress(video);
            });
          }
          const stats = fs.statSync(outPath);
          const probed = await probeVideoMetadata(outPath);
          video.renditions[tier] = {
            ...video.renditions[tier],
            status: 'completed',
            progress: 100,
            bitrateKbps: probed.bitrateKbps || TIER_SPECS[tier].targetBitrateKbps,
            fileSizeBytes: stats.size,
            updatedAtMs: Date.now(),
          };
          recomputeOverallProgress(video);
        }
        if (fs.existsSync(tempSource)) fs.unlinkSync(tempSource);
      } catch (err) {
        console.error(`Seed media generation error for ${sample.videoId}:`, err);
      }
    } else {
      for (const tier of QUALITY_TIERS) {
        const outPath = path.join(mediaDir, `${tier}.mp4`);
        const exists = fs.existsSync(outPath);
        const size = exists ? fs.statSync(outPath).size : TIER_SPECS[tier].targetBitrateKbps * 1000;
        const probed = exists ? await probeVideoMetadata(outPath) : null;
        video.renditions[tier] = {
          ...video.renditions[tier],
          status: 'completed',
          progress: 100,
          bitrateKbps: probed?.bitrateKbps || TIER_SPECS[tier].targetBitrateKbps,
          fileSizeBytes: size,
          updatedAtMs: Date.now(),
        };
      }
      recomputeOverallProgress(video);
    }

    video.originalSizeBytes = Math.max(video.renditions['1080p'].fileSizeBytes * 2, 1024);
    persistStore();
  }
}

const SAMPLE_VIDEO_IDS = new Set([
  'vid_aerial_chiangmai',
  'vid_color_suite_reel',
  'vid_bangkok_expressway',
]);

async function recoverInterruptedJobsAndUploads(): Promise<void> {
  const activeUploadSourceFiles = new Set<string>();
  let storeChanged = false;

  for (const video of Object.values(store.videos)) {
    if (SAMPLE_VIDEO_IDS.has(video.videoId)) continue;
    if (video.transcodeStatus !== 'queued' && video.transcodeStatus !== 'processing') continue;

    const mediaDir = path.join(MEDIA_DIR, video.videoId);
    const matchingSource = fs
      .readdirSync(UPLOADS_DIR)
      .find((name) => name.startsWith(video.videoId));
    const sourcePath = matchingSource ? path.join(UPLOADS_DIR, matchingSource) : null;

    let completedTiers = 0;
    for (const tier of QUALITY_TIERS) {
      const outPath = path.join(mediaDir, `${tier}.mp4`);
      if (fs.existsSync(outPath) && fs.statSync(outPath).size > 512) {
        const stats = fs.statSync(outPath);
        if (video.renditions[tier].status !== 'completed') {
          const probed = await probeVideoMetadata(outPath);
          video.renditions[tier] = {
            ...video.renditions[tier],
            status: 'completed',
            progress: 100,
            fileSizeBytes: stats.size,
            bitrateKbps: probed.bitrateKbps || TIER_SPECS[tier].targetBitrateKbps,
            updatedAtMs: Date.now(),
          };
          storeChanged = true;
        }
        completedTiers += 1;
      }
    }

    if (completedTiers === QUALITY_TIERS.length) {
      recomputeOverallProgress(video);
      storeChanged = true;
    } else if (sourcePath && fs.existsSync(sourcePath) && fs.statSync(sourcePath).size > 512) {
      activeUploadSourceFiles.add(matchingSource!);
      enqueueTranscodeJob(video.videoId, sourcePath);
    } else {
      for (const tier of QUALITY_TIERS) {
        if (video.renditions[tier].status !== 'completed') {
          video.renditions[tier].status = 'failed';
          video.renditions[tier].progress = 0;
          video.renditions[tier].updatedAtMs = Date.now();
        }
      }
      recomputeOverallProgress(video);
      storeChanged = true;
    }
  }

  // Clean up orphaned/zero-byte leftover files in uploads/ that do not belong to active recovered jobs
  try {
    for (const entry of fs.readdirSync(UPLOADS_DIR)) {
      if (activeUploadSourceFiles.has(entry)) continue;
      if (entry.startsWith('upl_')) continue;
      const fullPath = path.join(UPLOADS_DIR, entry);
      if (fs.statSync(fullPath).isFile()) {
        fs.unlinkSync(fullPath);
      }
    }
  } catch {
    // Ignore upload cleanup failures
  }

  if (storeChanged) {
    persistStore();
  }
}

const upload = multer({
  dest: UPLOADS_DIR,
  limits: {
    fileSize: 512 * 1024 * 1024, // 512 MB cap
  },
});

async function startServer() {
  const app = express();
  app.use(express.json({ limit: '1mb' }));

  // --- Video Vault API ---
  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, videoCount: Object.keys(store.videos).length });
  });

  app.get('/api/videos', (req, res) => {
    const ownerId = typeof req.query.ownerId === 'string' ? req.query.ownerId.trim() : '';
    const all = Object.values(store.videos).sort((a, b) => b.createdAtMs - a.createdAtMs);
    const viewCountMap: Record<string, number> = {};
    for (const ev of store.viewEvents) {
      viewCountMap[ev.videoId] = (viewCountMap[ev.videoId] || 0) + 1;
    }
    const items = (ownerId
      ? all.filter((v) => v.ownerId === ownerId || v.ownerId === 'demo_creator')
      : all
    ).map((v) => ({
      ...v,
      viewCount: viewCountMap[v.videoId] || 0,
    }));
    const sharesMap: Record<string, SharePolicyRecord> = {};
    for (const v of items) {
      const s = store.shares[v.shareId];
      if (s) sharesMap[v.shareId] = stripShareSecret(s);
    }
    res.json({ videos: items, shares: sharesMap });
  });

  app.get('/api/analytics', (req, res) => {
    const ownerId = typeof req.query.ownerId === 'string' ? req.query.ownerId.trim() : '';
    const days = Math.min(30, Math.max(7, Number(req.query.days) || 7));
    const now = Date.now();
    const dayMs = 86_400_000;

    const visibleVideos = Object.values(store.videos).filter((v) =>
      ownerId ? v.ownerId === ownerId || v.ownerId === 'demo_creator' : true,
    );
    const visibleIds = new Set(visibleVideos.map((v) => v.videoId));

    const dateKeys: string[] = [];
    const dailyMap: Record<string, DailyViewPoint> = {};
    for (let i = days - 1; i >= 0; i -= 1) {
      const key = formatDateKey(now - i * dayMs);
      dateKeys.push(key);
      dailyMap[key] = {
        date: key,
        label: formatThaiShortDate(key),
        totalViews: 0,
        shareViews: 0,
        directViews: 0,
      };
    }

    const tierCounts: Record<QualityTier, number> = {
      '360p': 0,
      '480p': 0,
      '720p': 0,
      '1080p': 0,
    };

    const perVideoMap: Record<string, VideoAnalyticsSummary> = {};
    for (const v of visibleVideos) {
      perVideoMap[v.videoId] = {
        videoId: v.videoId,
        title: v.title,
        visibility: v.visibility,
        totalViews: 0,
        shareViews: 0,
        directViews: 0,
        tierBreakdown: { '360p': 0, '480p': 0, '720p': 0, '1080p': 0 },
        lastViewedAtMs: 0,
      };
    }

    let totalViews = 0;
    let totalShareViews = 0;

    for (const ev of store.viewEvents) {
      if (!visibleIds.has(ev.videoId)) continue;
      totalViews += 1;
      if (ev.source === 'share') totalShareViews += 1;
      if (QUALITY_TIERS.includes(ev.tier)) {
        tierCounts[ev.tier] += 1;
      }

      if (dailyMap[ev.date]) {
        dailyMap[ev.date].totalViews += 1;
        if (ev.source === 'share') dailyMap[ev.date].shareViews += 1;
        else dailyMap[ev.date].directViews += 1;
      }

      const summary = perVideoMap[ev.videoId];
      if (summary) {
        summary.totalViews += 1;
        if (ev.source === 'share') summary.shareViews += 1;
        else summary.directViews += 1;
        summary.tierBreakdown[ev.tier] = (summary.tierBreakdown[ev.tier] || 0) + 1;
        if (ev.timestampMs > summary.lastViewedAtMs) summary.lastViewedAtMs = ev.timestampMs;
      }
    }

    const perVideo = Object.values(perVideoMap).sort((a, b) => b.totalViews - a.totalViews);
    const tierTotals = QUALITY_TIERS.map((tier) => ({ tier, views: tierCounts[tier] }));
    const topTierEntry = [...tierTotals].sort((a, b) => b.views - a.views)[0];

    const payload: AnalyticsDashboardData = {
      totalViews,
      totalShareViews,
      topVideoTitle: perVideo[0]?.title || '—',
      topTier: topTierEntry?.tier || '1080p',
      dailySeries: dateKeys.map((k) => dailyMap[k]),
      perVideo,
      tierTotals,
    };

    res.json(payload);
  });

  app.post('/api/videos/:videoId/view', (req, res) => {
    const { videoId } = req.params;
    const video = store.videos[videoId];
    if (!video) {
      res.status(404).json({ error: 'ไม่พบวิดีโอ' });
      return;
    }
    const source = req.body?.source === 'share' ? 'share' : 'direct';
    const rawTier = req.body?.tier as QualityTier;
    const tier: QualityTier = QUALITY_TIERS.includes(rawTier) ? rawTier : '720p';
    const now = Date.now();

    store.viewEvents.push({
      videoId,
      date: formatDateKey(now),
      source,
      tier,
      timestampMs: now,
    });
    if (store.viewEvents.length > 5000) {
      store.viewEvents.splice(0, store.viewEvents.length - 5000);
    }
    persistStore();
    const total = store.viewEvents.filter((e) => e.videoId === videoId).length;
    res.json({ videoId, viewCount: total });
  });

  app.post('/api/videos/upload', upload.single('video'), async (req, res) => {
    const file = req.file;
    if (!file) {
      res.status(400).json({ error: 'กรุณาแนบไฟล์วิดีโอที่ต้องการอัปโหลด' });
      return;
    }

    const cleanupFile = () => {
      try {
        if (fs.existsSync(file.path)) fs.unlinkSync(file.path);
      } catch {
        // Ignore
      }
    };

    const validation = validateVideoFileClient({
      name: file.originalname,
      type: file.mimetype,
      size: file.size,
    });

    if (!validation.valid) {
      cleanupFile();
      res.status(400).json({ error: validation.reason || 'ไฟล์ไม่ถูกต้อง' });
      return;
    }

    // Server-side binary magic bytes inspection
    const fd = fs.openSync(file.path, 'r');
    const headerBuf = Buffer.alloc(16);
    fs.readSync(fd, headerBuf, 0, 16, 0);
    fs.closeSync(fd);

    if (!hasValidVideoMagicBytes(headerBuf, validation.extension)) {
      cleanupFile();
      res.status(400).json({
        error: 'โครงสร้างไบต์ส่วนหัวของไฟล์ไม่ตรงกับรูปแบบวิดีโอ ระบบปฏิเสธไฟล์ปลอมแปลงสกุลเพื่อความปลอดภัย',
      });
      return;
    }

    const ownerId =
      typeof req.body?.ownerId === 'string' && BLUEPRINT_CONSTRAINTS.ID_PATTERN.test(req.body.ownerId)
        ? req.body.ownerId.slice(0, 128)
        : 'demo_creator';
    const rawTitle =
      typeof req.body?.title === 'string' && req.body.title.trim().length > 0
        ? req.body.title.trim()
        : file.originalname.replace(/\.[^.]+$/, '');
    const title = rawTitle.slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH);
    const visibilityInput = req.body?.visibility as ShareVisibility;
    const visibility: ShareVisibility = ['public', 'unlisted', 'restricted', 'private'].includes(visibilityInput)
      ? visibilityInput
      : 'private';

    const videoId = `vid_${crypto.randomBytes(6).toString('hex')}`;
    const shareId = `shr_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const probed = await probeVideoMetadata(file.path);

    const record: VideoRecord = {
      videoId,
      ownerId,
      title,
      originalFileName: file.originalname.slice(0, BLUEPRINT_CONSTRAINTS.FILENAME_MAX_LENGTH),
      mimeType: validation.normalizedMime,
      extension: validation.extension,
      originalSizeBytes: file.size,
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      thumbnailUrl: DEFAULT_THUMBNAILS.studio,
      transcodeStatus: 'queued',
      overallProgress: 0,
      visibility,
      shareId,
      renditions: makeInitialRenditions(videoId, ownerId),
      createdAtMs: now,
      updatedAtMs: now,
    };

    store.videos[videoId] = record;
    store.shares[shareId] = {
      shareId,
      videoId,
      ownerId,
      visibility,
      hasPassword: false,
      expiresAtMs: 0,
      allowedEmails: [],
      createdAtMs: now,
      updatedAtMs: now,
    };
    persistStore();

    enqueueTranscodeJob(videoId, file.path);

    res.status(201).json({
      video: record,
      share: stripShareSecret(store.shares[shareId]),
    });
  });

  interface ChunkUploadSession {
    uploadId: string;
    tempPath: string;
    fileName: string;
    mimeType: string;
    extension: string;
    totalSize: number;
    receivedBytes: number;
    nextChunkIndex: number;
    ownerId: string;
    title: string;
    visibility: ShareVisibility;
    createdAtMs: number;
  }

  const CHUNK_SIZE_BYTES = 8 * 1024 * 1024; // 8 MB chunks (safely below Cloud Run 32 MB limit)
  const MAX_CHUNKED_FILE_BYTES = 2 * 1024 * 1024 * 1024; // 2 GB max
  const uploadSessions = new Map<string, ChunkUploadSession>();

  const cleanupStaleUploadSessions = () => {
    const cutoff = Date.now() - 60 * 60 * 1000;
    for (const [id, session] of uploadSessions.entries()) {
      if (session.createdAtMs < cutoff) {
        try {
          if (fs.existsSync(session.tempPath)) fs.unlinkSync(session.tempPath);
        } catch {
          // Ignore
        }
        uploadSessions.delete(id);
      }
    }
  };

  app.post('/api/videos/upload/init', (req, res) => {
    cleanupStaleUploadSessions();
    const fileName = typeof req.body?.fileName === 'string' ? req.body.fileName.trim() : '';
    const mimeType = typeof req.body?.mimeType === 'string' ? req.body.mimeType.trim() : '';
    const fileSize = Number(req.body?.fileSize) || 0;

    if (fileSize <= 0 || fileSize > MAX_CHUNKED_FILE_BYTES) {
      res.status(400).json({ error: 'ขนาดไฟล์ไม่ถูกต้องหรือเกินขีดจำกัด 2 GB' });
      return;
    }

    const validation = validateVideoFileClient({
      name: fileName,
      type: mimeType,
      size: fileSize,
    });
    if (!validation.valid) {
      res.status(400).json({ error: validation.reason || 'ไฟล์ไม่ถูกต้อง' });
      return;
    }

    const ownerId =
      typeof req.body?.ownerId === 'string' && BLUEPRINT_CONSTRAINTS.ID_PATTERN.test(req.body.ownerId)
        ? req.body.ownerId.slice(0, 128)
        : 'demo_creator';
    const rawTitle =
      typeof req.body?.title === 'string' && req.body.title.trim().length > 0
        ? req.body.title.trim()
        : fileName.replace(/\.[^.]+$/, '');
    const title = rawTitle.slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH);
    const visibilityInput = req.body?.visibility as ShareVisibility;
    const visibility: ShareVisibility = ['public', 'unlisted', 'restricted', 'private'].includes(visibilityInput)
      ? visibilityInput
      : 'private';

    const uploadId = `upl_${crypto.randomBytes(8).toString('hex')}`;
    const tempPath = path.join(UPLOADS_DIR, `${uploadId}${validation.extension}`);
    fs.writeFileSync(tempPath, Buffer.alloc(0));

    uploadSessions.set(uploadId, {
      uploadId,
      tempPath,
      fileName: fileName.slice(0, BLUEPRINT_CONSTRAINTS.FILENAME_MAX_LENGTH),
      mimeType: validation.normalizedMime,
      extension: validation.extension,
      totalSize: fileSize,
      receivedBytes: 0,
      nextChunkIndex: 0,
      ownerId,
      title,
      visibility,
      createdAtMs: Date.now(),
    });

    res.status(201).json({
      uploadId,
      chunkSizeBytes: CHUNK_SIZE_BYTES,
    });
  });

  app.post(
    '/api/videos/upload/chunk/:uploadId',
    express.raw({ type: 'application/octet-stream', limit: '16mb' }),
    (req, res) => {
      const { uploadId } = req.params;
      const session = uploadSessions.get(uploadId);
      if (!session) {
        res.status(404).json({ error: 'ไม่พบเซสชันอัปโหลดหรือเซสชันหมดอายุแล้ว กรุณาลองอัปโหลดใหม่' });
        return;
      }

      const chunkIndex = Number.parseInt(String(req.headers['x-chunk-index'] ?? '-1'), 10);
      if (!Number.isFinite(chunkIndex) || chunkIndex !== session.nextChunkIndex) {
        res.status(400).json({
          error: `ลำดับชิ้นส่วนไฟล์ไม่ถูกต้อง (คาดหวังส่วนที่ ${session.nextChunkIndex})`,
        });
        return;
      }

      const chunkBuf = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
      if (chunkBuf.length === 0) {
        res.status(400).json({ error: 'ชิ้นส่วนไฟล์ว่างเปล่า' });
        return;
      }

      if (session.receivedBytes + chunkBuf.length > session.totalSize) {
        res.status(400).json({ error: 'ขนาดข้อมูลที่ส่งเกินขนาดไฟล์ที่ลงทะเบียนไว้' });
        return;
      }

      // Inspect magic bytes immediately on chunk 0
      if (chunkIndex === 0 && !hasValidVideoMagicBytes(chunkBuf.subarray(0, 16), session.extension)) {
        try {
          if (fs.existsSync(session.tempPath)) fs.unlinkSync(session.tempPath);
        } catch {
          // Ignore
        }
        uploadSessions.delete(uploadId);
        res.status(400).json({
          error: 'โครงสร้างไบต์ส่วนหัวของไฟล์ไม่ตรงกับรูปแบบวิดีโอ ระบบปฏิเสธไฟล์ปลอมแปลงสกุลเพื่อความปลอดภัย',
        });
        return;
      }

      fs.appendFileSync(session.tempPath, chunkBuf);
      session.receivedBytes += chunkBuf.length;
      session.nextChunkIndex += 1;

      res.json({
        uploadId,
        receivedBytes: session.receivedBytes,
        totalSize: session.totalSize,
        nextChunkIndex: session.nextChunkIndex,
      });
    },
  );

  app.post('/api/videos/upload/complete/:uploadId', async (req, res) => {
    const { uploadId } = req.params;
    const session = uploadSessions.get(uploadId);
    if (!session) {
      res.status(404).json({ error: 'ไม่พบเซสชันอัปโหลดสำหรับยืนยันไฟล์' });
      return;
    }

    const cleanupSession = () => {
      uploadSessions.delete(uploadId);
      try {
        if (fs.existsSync(session.tempPath)) fs.unlinkSync(session.tempPath);
      } catch {
        // Ignore
      }
    };

    if (!fs.existsSync(session.tempPath) || session.receivedBytes !== session.totalSize) {
      cleanupSession();
      res.status(400).json({ error: 'ไฟล์ที่อัปโหลดยังไม่ครบสมบูรณ์ กรุณาลองใหม่อีกครั้ง' });
      return;
    }

    const fd = fs.openSync(session.tempPath, 'r');
    const headerBuf = Buffer.alloc(16);
    fs.readSync(fd, headerBuf, 0, 16, 0);
    fs.closeSync(fd);

    if (!hasValidVideoMagicBytes(headerBuf, session.extension)) {
      cleanupSession();
      res.status(400).json({
        error: 'โครงสร้างไบต์ส่วนหัวของไฟล์ไม่ตรงกับรูปแบบวิดีโอ ระบบปฏิเสธไฟล์ปลอมแปลงสกุลเพื่อความปลอดภัย',
      });
      return;
    }

    uploadSessions.delete(uploadId);

    const videoId = `vid_${crypto.randomBytes(6).toString('hex')}`;
    const shareId = `shr_${crypto.randomBytes(6).toString('hex')}`;
    const now = Date.now();
    const probed = await probeVideoMetadata(session.tempPath);

    const record: VideoRecord = {
      videoId,
      ownerId: session.ownerId,
      title: session.title,
      originalFileName: session.fileName,
      mimeType: session.mimeType,
      extension: session.extension,
      originalSizeBytes: session.totalSize,
      durationSec: probed.durationSec,
      width: probed.width,
      height: probed.height,
      thumbnailUrl: DEFAULT_THUMBNAILS.studio,
      transcodeStatus: 'queued',
      overallProgress: 0,
      visibility: session.visibility,
      shareId,
      renditions: makeInitialRenditions(videoId, session.ownerId),
      createdAtMs: now,
      updatedAtMs: now,
    };

    store.videos[videoId] = record;
    store.shares[shareId] = {
      shareId,
      videoId,
      ownerId: session.ownerId,
      visibility: session.visibility,
      hasPassword: false,
      expiresAtMs: 0,
      allowedEmails: [],
      createdAtMs: now,
      updatedAtMs: now,
    };
    persistStore();

    enqueueTranscodeJob(videoId, session.tempPath);

    res.status(201).json({
      video: record,
      share: stripShareSecret(store.shares[shareId]),
    });
  });

  app.post('/api/videos/remote-url', async (req, res) => {
    const ownerId =
      typeof req.body?.ownerId === 'string' && BLUEPRINT_CONSTRAINTS.ID_PATTERN.test(req.body.ownerId)
        ? req.body.ownerId.slice(0, 128)
        : 'demo_creator';
    const visibilityInput = req.body?.visibility as ShareVisibility;
    const visibility: ShareVisibility = ['public', 'unlisted', 'restricted', 'private'].includes(visibilityInput)
      ? visibilityInput
      : 'private';
    const useSampleFeed = req.body?.useSampleFeed === true;
    const rawUrl = typeof req.body?.url === 'string' ? req.body.url.trim() : '';
    const cookiesText = typeof req.body?.cookiesText === 'string' ? req.body.cookiesText : undefined;

    if (!useSampleFeed) {
      const urlCheck = validateRemoteVideoUrl(rawUrl);
      if (!urlCheck.valid || !urlCheck.normalizedUrl) {
        res.status(400).json({ error: urlCheck.reason || 'ลิงก์วิดีโอไม่ถูกต้อง' });
        return;
      }

      const videoId = `vid_${crypto.randomBytes(6).toString('hex')}`;
      const shareId = `shr_${crypto.randomBytes(6).toString('hex')}`;

      try {
        const resolved = await resolveAndDownloadRemoteVideo({
          rawUrl: urlCheck.normalizedUrl,
          videoId,
          uploadsDir: UPLOADS_DIR,
          rootDir: ROOT_DIR,
          cookiesText,
        });

        const probed = await probeVideoMetadata(resolved.filePath);
        const now = Date.now();
        const customTitle =
          typeof req.body?.title === 'string' && req.body.title.trim().length > 0
            ? req.body.title.trim()
            : resolved.title || resolved.fileName.replace(/\.[^.]+$/, '') || 'วิดีโอจาก URL ระยะไกล';

        const record: VideoRecord = {
          videoId,
          ownerId,
          title: customTitle.slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH),
          originalFileName: resolved.fileName.slice(0, BLUEPRINT_CONSTRAINTS.FILENAME_MAX_LENGTH),
          mimeType: resolved.mimeType,
          extension: resolved.extension,
          originalSizeBytes: resolved.fileSizeBytes,
          durationSec: probed.durationSec,
          width: probed.width,
          height: probed.height,
          thumbnailUrl: DEFAULT_THUMBNAILS.city,
          transcodeStatus: 'queued',
          overallProgress: 0,
          visibility,
          shareId,
          sourceUrl: urlCheck.normalizedUrl,
          sourcePlatform: resolved.platformLabel,
          viewCount: 0,
          renditions: makeInitialRenditions(videoId, ownerId),
          createdAtMs: now,
          updatedAtMs: now,
        };

        store.videos[videoId] = record;
        store.shares[shareId] = {
          shareId,
          videoId,
          ownerId,
          visibility,
          hasPassword: false,
          expiresAtMs: 0,
          allowedEmails: [],
          createdAtMs: now,
          updatedAtMs: now,
        };
        persistStore();

        enqueueTranscodeJob(videoId, resolved.filePath);

        res.status(201).json({
          video: record,
          share: stripShareSecret(store.shares[shareId]),
        });
        return;
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        res.status(400).json({ error: message });
        return;
      }
    }

    // Internal sample remote-URL ingestion preset (useful in airgapped sandboxes)
    const videoId = `vid_${crypto.randomBytes(6).toString('hex')}`;
    const shareId = `shr_${crypto.randomBytes(6).toString('hex')}`;
    const sourcePath = path.join(UPLOADS_DIR, `${videoId}_remote_sample.mp4`);
    try {
      await generateStillMotionSource(DEFAULT_THUMBNAILS.city, sourcePath, 6);
    } catch (err) {
      res.status(500).json({ error: `ไม่สามารถเตรียมวิดีโอระยะไกลได้: ${String(err)}` });
      return;
    }
    const size = fs.statSync(sourcePath).size;
    const now = Date.now();
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim().length > 0
        ? req.body.title.trim().slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH)
        : 'วิดีโอนำเข้าจาก URL ระยะไกล (CDN Stream)';

    const record: VideoRecord = {
      videoId,
      ownerId,
      title,
      originalFileName: 'remote_stream_ingest.mp4',
      mimeType: 'video/mp4',
      extension: '.mp4',
      originalSizeBytes: size,
      durationSec: 6,
      width: 1920,
      height: 1080,
      thumbnailUrl: DEFAULT_THUMBNAILS.city,
      transcodeStatus: 'queued',
      overallProgress: 0,
      visibility,
      shareId,
      sourceUrl: rawUrl || 'https://cdn.klangvault.demo/streams/bangkok-master.m3u8',
      viewCount: 0,
      renditions: makeInitialRenditions(videoId, ownerId),
      createdAtMs: now,
      updatedAtMs: now,
    };

    store.videos[videoId] = record;
    store.shares[shareId] = {
      shareId,
      videoId,
      ownerId,
      visibility,
      hasPassword: false,
      expiresAtMs: 0,
      allowedEmails: [],
      createdAtMs: now,
      updatedAtMs: now,
    };
    persistStore();
    enqueueTranscodeJob(videoId, sourcePath);

    res.status(201).json({
      video: record,
      share: stripShareSecret(store.shares[shareId]),
    });
  });

  app.post('/api/videos/demo-ingest', async (req, res) => {
    const ownerId =
      typeof req.body?.ownerId === 'string' && BLUEPRINT_CONSTRAINTS.ID_PATTERN.test(req.body.ownerId)
        ? req.body.ownerId.slice(0, 128)
        : 'demo_creator';
    const preset = (req.body?.preset as keyof typeof DEFAULT_THUMBNAILS) || 'mountain';
    const thumb = DEFAULT_THUMBNAILS[preset] || DEFAULT_THUMBNAILS.mountain;
    const title =
      typeof req.body?.title === 'string' && req.body.title.trim().length > 0
        ? req.body.title.trim().slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH)
        : `วิดีโอนำเข้าใหม่ ${new Date().toLocaleTimeString('th-TH')}`;
    const visibilityInput = req.body?.visibility as ShareVisibility;
    const visibility: ShareVisibility = ['public', 'unlisted', 'restricted', 'private'].includes(visibilityInput)
      ? visibilityInput
      : 'private';

    const videoId = `vid_${crypto.randomBytes(6).toString('hex')}`;
    const shareId = `shr_${crypto.randomBytes(6).toString('hex')}`;
    const sourcePath = path.join(UPLOADS_DIR, `${videoId}_source.mp4`);

    try {
      await generateStillMotionSource(thumb, sourcePath, 6);
    } catch (err) {
      res.status(500).json({ error: `ไม่สามารถสร้างไฟล์ทดสอบได้: ${String(err)}` });
      return;
    }

    const size = fs.statSync(sourcePath).size;
    const now = Date.now();
    const record: VideoRecord = {
      videoId,
      ownerId,
      title,
      originalFileName: `${videoId}.mp4`,
      mimeType: 'video/mp4',
      extension: '.mp4',
      originalSizeBytes: size,
      durationSec: 6,
      width: 1920,
      height: 1080,
      thumbnailUrl: thumb,
      transcodeStatus: 'queued',
      overallProgress: 0,
      visibility,
      shareId,
      renditions: makeInitialRenditions(videoId, ownerId),
      createdAtMs: now,
      updatedAtMs: now,
    };

    store.videos[videoId] = record;
    store.shares[shareId] = {
      shareId,
      videoId,
      ownerId,
      visibility,
      hasPassword: false,
      expiresAtMs: 0,
      allowedEmails: [],
      createdAtMs: now,
      updatedAtMs: now,
    };
    persistStore();

    enqueueTranscodeJob(videoId, sourcePath);

    res.status(201).json({
      video: record,
      share: stripShareSecret(store.shares[shareId]),
    });
  });

  app.patch('/api/videos/:videoId', (req, res) => {
    const { videoId } = req.params;
    const video = store.videos[videoId];
    if (!video) {
      res.status(404).json({ error: 'ไม่พบวิดีโอในคลัง' });
      return;
    }
    if (typeof req.body?.title === 'string' && req.body.title.trim()) {
      video.title = req.body.title.trim().slice(0, BLUEPRINT_CONSTRAINTS.TITLE_MAX_LENGTH);
    }
    if (['public', 'unlisted', 'restricted', 'private'].includes(req.body?.visibility)) {
      video.visibility = req.body.visibility as ShareVisibility;
      if (store.shares[video.shareId]) {
        store.shares[video.shareId].visibility = video.visibility;
        store.shares[video.shareId].updatedAtMs = Date.now();
      }
    }
    video.updatedAtMs = Date.now();
    persistStore();
    res.json({ video });
  });

  app.delete('/api/videos/:videoId', (req, res) => {
    const { videoId } = req.params;
    const video = store.videos[videoId];
    if (!video) {
      res.status(404).json({ error: 'ไม่พบวิดีโอที่ต้องการลบ' });
      return;
    }
    delete store.shares[video.shareId];
    delete store.videos[videoId];
    persistStore();

    const outDir = path.join(MEDIA_DIR, videoId);
    try {
      if (fs.existsSync(outDir)) fs.rmSync(outDir, { recursive: true, force: true });
    } catch {
      // Ignore cleanup failures
    }
    res.json({ deleted: true });
  });

  // --- Share Access & Security Policies ---
  app.put('/api/shares/:shareId', (req, res) => {
    const { shareId } = req.params;
    const share = store.shares[shareId];
    if (!share) {
      res.status(404).json({ error: 'ไม่พบลิงก์แชร์นี้' });
      return;
    }

    const visibilityInput = req.body?.visibility as ShareVisibility;
    if (!['public', 'unlisted', 'restricted', 'private'].includes(visibilityInput)) {
      res.status(400).json({ error: 'ระดับสิทธิ์การมองเห็นไม่ถูกต้อง' });
      return;
    }

    const expiresAtMs = Number(req.body?.expiresAtMs) || 0;
    const allowedEmails =
      visibilityInput === 'restricted' && Array.isArray(req.body?.allowedEmails)
        ? normalizeAllowedEmails(req.body.allowedEmails)
        : [];

    share.visibility = visibilityInput;
    share.expiresAtMs = expiresAtMs >= 0 ? expiresAtMs : 0;
    share.allowedEmails = allowedEmails;

    if (req.body?.removePassword === true) {
      share.hasPassword = false;
      share.passwordHash = undefined;
    } else if (typeof req.body?.password === 'string' && req.body.password.length > 0) {
      share.hasPassword = true;
      share.passwordHash = hashPassword(req.body.password);
    }

    share.updatedAtMs = Date.now();
    if (store.videos[share.videoId]) {
      store.videos[share.videoId].visibility = visibilityInput;
      store.videos[share.videoId].updatedAtMs = share.updatedAtMs;
    }
    persistStore();

    res.json({ share: stripShareSecret(share), video: store.videos[share.videoId] });
  });

  app.get('/api/shares/:shareId', (req, res) => {
    const { shareId } = req.params;
    const share = store.shares[shareId];
    if (!share) {
      res.status(404).json({ error: 'ไม่พบลิงก์แชร์นี้หรืออาจถูกลบแล้ว' });
      return;
    }
    const video = store.videos[share.videoId];
    if (!video) {
      res.status(404).json({ error: 'ไม่พบไฟล์วิดีโอที่ผูกกับลิงก์นี้' });
      return;
    }

    const viewerId = typeof req.query.viewerId === 'string' ? req.query.viewerId : null;
    const viewerEmail = typeof req.query.viewerEmail === 'string' ? req.query.viewerEmail : null;
    const passwordVerified = req.query.unlocked === '1';

    const access = evaluateShareAccess({
      visibility: share.visibility,
      expiresAtMs: share.expiresAtMs,
      nowMs: Date.now(),
      hasPassword: share.hasPassword,
      passwordVerified,
      ownerId: share.ownerId,
      viewerId,
      viewerEmail,
      allowedEmails: share.allowedEmails,
    });

    // Never leak allowedEmails list to unauthorized visitors
    const safeShare = stripShareSecret(share);
    if (viewerId !== share.ownerId) {
      safeShare.allowedEmails = [];
    }

    res.json({
      share: safeShare,
      access,
      video: access.allowed ? video : { videoId: video.videoId, title: video.title, durationSec: video.durationSec },
    });
  });

  app.post('/api/shares/:shareId/verify', (req, res) => {
    const { shareId } = req.params;
    const share = store.shares[shareId];
    if (!share) {
      res.status(404).json({ error: 'ไม่พบลิงก์แชร์นี้' });
      return;
    }
    const password = typeof req.body?.password === 'string' ? req.body.password : '';
    if (!share.hasPassword || !share.passwordHash) {
      res.json({ verified: true });
      return;
    }
    if (!verifyPasswordHash(password, share.passwordHash)) {
      res.status(401).json({ verified: false, error: 'รหัสผ่านไม่ถูกต้อง กรุณาลองใหม่อีกครั้ง' });
      return;
    }
    res.json({ verified: true, video: store.videos[share.videoId] });
  });

  // --- Adaptive Bitrate HTTP Range Streaming ---
  app.get('/api/stream/:videoId/:tier', (req, res) => {
    const { videoId, tier } = req.params;
    if (!BLUEPRINT_CONSTRAINTS.ID_PATTERN.test(videoId) || !(QUALITY_TIERS as readonly string[]).includes(tier)) {
      res.status(400).json({ error: 'Invalid stream parameters' });
      return;
    }

    const filePath = path.join(MEDIA_DIR, videoId, `${tier}.mp4`);
    if (!fs.existsSync(filePath)) {
      res.status(404).json({ error: 'Rendition not ready yet' });
      return;
    }

    const stat = fs.statSync(filePath);
    const fileSize = stat.size;
    const range = req.headers.range;

    if (range) {
      const parts = range.replace(/bytes=/, '').split('-');
      const start = Number.parseInt(parts[0], 10);
      const end = parts[1] ? Number.parseInt(parts[1], 10) : fileSize - 1;
      const chunkSize = end - start + 1;
      const stream = fs.createReadStream(filePath, { start, end });
      res.writeHead(206, {
        'Content-Range': `bytes ${start}-${end}/${fileSize}`,
        'Accept-Ranges': 'bytes',
        'Content-Length': chunkSize,
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
      });
      stream.pipe(res);
    } else {
      res.writeHead(200, {
        'Content-Length': fileSize,
        'Accept-Ranges': 'bytes',
        'Content-Type': 'video/mp4',
        'Cache-Control': 'no-store',
      });
      fs.createReadStream(filePath).pipe(res);
    }
  });

  // Ensure all /api errors return JSON rather than HTML pages
  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const status = (err as { status?: number })?.status || 500;
    const message = err instanceof Error ? err.message : 'เกิดข้อผิดพลาดภายในเซิร์ฟเวอร์';
    res.status(status).json({ error: message });
  });

  // --- Vite / Static SPA ---
  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.join(ROOT_DIR, 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  const port = Number(process.env.PORT) || 3000;
  app.listen(port, '0.0.0.0', () => {
    console.log(`KlangVault server listening on http://0.0.0.0:${port}`);
    void recoverInterruptedJobsAndUploads();
    void seedSampleMediaAsync();
  });
}

startServer().catch((err) => {
  console.error('Failed to start KlangVault server:', err);
  process.exit(1);
});
