export type QualityTier = '360p' | '480p' | '720p' | '1080p';
export type TranscodeStatus = 'queued' | 'processing' | 'completed' | 'failed';
export type ShareVisibility = 'public' | 'unlisted' | 'restricted' | 'private';

export const QUALITY_TIERS: readonly QualityTier[] = ['360p', '480p', '720p', '1080p'] as const;

export const ALLOWED_VIDEO_EXTENSIONS = [
  '.mp4',
  '.mkv',
  '.mov',
  '.avi',
  '.webm',
  '.flv',
  '.3gp',
  '.m4v',
  '.ts',
  '.mts',
  '.m2ts',
  '.wmv',
  '.ogv',
] as const;

export const ALLOWED_VIDEO_MIME_SET = new Set([
  'video/mp4',
  'video/x-matroska',
  'video/quicktime',
  'video/x-msvideo',
  'video/avi',
  'video/webm',
  'video/x-flv',
  'video/3gpp',
  'video/3gpp2',
  'video/x-m4v',
  'video/mp2t',
  'video/x-ms-wmv',
  'video/ogg',
  'video/mpeg',
]);

// Blueprint-synchronized constraints (verbatim from firebase-blueprint.json)
export const BLUEPRINT_CONSTRAINTS = {
  ID_PATTERN: /^[a-zA-Z0-9_\-]+$/,
  ID_MAX_LENGTH: 128,
  TITLE_MAX_LENGTH: 160,
  FILENAME_MAX_LENGTH: 255,
  MIME_PATTERN: /^video\/[a-zA-Z0-9.+\-]+$/,
  EXT_PATTERN: /^\.[a-z0-9]+$/,
  ALLOWED_EMAILS_MAX: 20,
  EMAIL_MAX_LENGTH: 200,
} as const;

export interface VideoValidationResult {
  valid: boolean;
  extension: string;
  normalizedMime: string;
  reason?: string;
}

export function extractFileExtension(fileName: string): string {
  const trimmed = fileName.trim().toLowerCase();
  const lastDot = trimmed.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === trimmed.length - 1) return '';
  return trimmed.slice(lastDot);
}

/**
 * Validates that a candidate upload is strictly a video file by checking both
 * extension allowlist and MIME type (rejecting documents, images, audio, archives, etc.).
 */
export function validateVideoFileClient(file: {
  name: string;
  type: string;
  size: number;
}): VideoValidationResult {
  const extension = extractFileExtension(file.name);
  const rawMime = (file.type || '').trim().toLowerCase();

  if (!file.name || file.name.trim().length === 0) {
    return {
      valid: false,
      extension,
      normalizedMime: rawMime,
      reason: 'ไม่พบชื่อไฟล์ กรุณาเลือกไฟล์วิดีโอที่ถูกต้อง',
    };
  }

  if (file.size <= 0) {
    return {
      valid: false,
      extension,
      normalizedMime: rawMime,
      reason: 'ไฟล์มีขนาด 0 ไบต์ ไม่สามารถนำเข้าคลังวิดีโอได้',
    };
  }

  if (!extension || !(ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(extension)) {
    return {
      valid: false,
      extension,
      normalizedMime: rawMime,
      reason: `ไม่อนุญาตไฟล์สกุล "${extension || 'ไม่ระบุ'}" — คลังนี้รับเฉพาะไฟล์วิดีโอ (${ALLOWED_VIDEO_EXTENSIONS.slice(0, 9).join(', ')} ฯลฯ)`,
    };
  }

  // Some browsers report empty MIME or application/octet-stream for .mkv / .flv / .ts
  const isBrowserVideoMime = rawMime.startsWith('video/') || ALLOWED_VIDEO_MIME_SET.has(rawMime);
  const isGenericBinaryFallback =
    rawMime === '' || rawMime === 'application/octet-stream' || rawMime === 'video/mp2t';

  if (!isBrowserVideoMime && !isGenericBinaryFallback) {
    return {
      valid: false,
      extension,
      normalizedMime: rawMime,
      reason: `ชนิดไฟล์ "${rawMime}" ไม่ใช่วิดีโอ (video/*) ระบบปฏิเสธการอัปโหลดไฟล์ประเภทอื่น`,
    };
  }

  const fallbackMimeMap: Record<string, string> = {
    '.mp4': 'video/mp4',
    '.mkv': 'video/x-matroska',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.webm': 'video/webm',
    '.flv': 'video/x-flv',
    '.3gp': 'video/3gpp',
    '.m4v': 'video/x-m4v',
    '.ts': 'video/mp2t',
    '.mts': 'video/mp2t',
    '.m2ts': 'video/mp2t',
    '.wmv': 'video/x-ms-wmv',
    '.ogv': 'video/ogg',
  };

  const normalizedMime = rawMime.startsWith('video/')
    ? rawMime
    : fallbackMimeMap[extension] || 'video/mp4';

  return {
    valid: true,
    extension,
    normalizedMime,
  };
}

/**
 * Validates binary magic header bytes on the server to prevent renamed non-video files
 * (e.g., a PNG or PDF renamed to .mp4) from entering the vault.
 */
export function hasValidVideoMagicBytes(header: Uint8Array, extension: string): boolean {
  if (header.length < 4) return false;

  // Reject well-known non-video headers immediately (PNG, JPEG, PDF, GIF, ZIP/DOCX, ELF)
  if (header[0] === 0x89 && header[1] === 0x50 && header[2] === 0x4e && header[3] === 0x47) return false; // PNG
  if (header[0] === 0xff && header[1] === 0xd8 && header[2] === 0xff) return false; // JPEG
  if (header[0] === 0x25 && header[1] === 0x50 && header[2] === 0x44 && header[3] === 0x46) return false; // %PDF
  if (header[0] === 0x47 && header[1] === 0x49 && header[2] === 0x46 && header[3] === 0x38) return false; // GIF8
  if (header[0] === 0x50 && header[1] === 0x4b && header[2] === 0x03 && header[3] === 0x04) return false; // ZIP

  const ext = extension.toLowerCase();
  if (ext === '.mp4' || ext === '.mov' || ext === '.m4v' || ext === '.3gp') {
    // ISO Base Media File Format: 'ftyp' at byte offset 4, or 'moov'/'mdat'/'wide'/'free'
    if (header.length >= 8) {
      const box = String.fromCharCode(header[4], header[5], header[6], header[7]);
      return box === 'ftyp' || box === 'moov' || box === 'mdat' || box === 'wide' || box === 'free';
    }
  }
  if (ext === '.mkv' || ext === '.webm') {
    // EBML header: 0x1A 0x45 0xDF 0xA3
    return header[0] === 0x1a && header[1] === 0x45 && header[2] === 0xdf && header[3] === 0xa3;
  }
  if (ext === '.avi') {
    // RIFF....AVI
    if (header.length >= 11) {
      const riff = String.fromCharCode(header[0], header[1], header[2], header[3]);
      const avi = String.fromCharCode(header[8], header[9], header[10]);
      return riff === 'RIFF' && avi === 'AVI';
    }
  }
  if (ext === '.flv') {
    return header[0] === 0x46 && header[1] === 0x4c && header[2] === 0x56; // FLV
  }
  if (ext === '.ts' || ext === '.mts' || ext === '.m2ts') {
    return header[0] === 0x47 || (header.length >= 5 && header[4] === 0x47); // MPEG-TS sync byte
  }
  if (ext === '.ogv') {
    return String.fromCharCode(header[0], header[1], header[2], header[3]) === 'OggS';
  }
  if (ext === '.wmv') {
    return header[0] === 0x30 && header[1] === 0x26 && header[2] === 0xb2 && header[3] === 0x75;
  }

  return true;
}

export interface ShareAccessEvaluationInput {
  visibility: ShareVisibility;
  expiresAtMs: number;
  nowMs: number;
  hasPassword: boolean;
  passwordVerified: boolean;
  ownerId: string;
  viewerId?: string | null;
  viewerEmail?: string | null;
  allowedEmails: string[];
}

export interface ShareAccessEvaluationResult {
  allowed: boolean;
  reason?: 'expired' | 'private' | 'auth_required' | 'email_not_allowed' | 'password_required';
}

export function evaluateShareAccess(input: ShareAccessEvaluationInput): ShareAccessEvaluationResult {
  const isOwner = Boolean(input.viewerId && input.viewerId === input.ownerId);

  if (input.expiresAtMs > 0 && input.nowMs > input.expiresAtMs && !isOwner) {
    return { allowed: false, reason: 'expired' };
  }

  if (input.visibility === 'private' && !isOwner) {
    return { allowed: false, reason: 'private' };
  }

  if (input.visibility === 'restricted' && !isOwner) {
    if (!input.viewerEmail) {
      return { allowed: false, reason: 'auth_required' };
    }
    const normalizedViewer = input.viewerEmail.trim().toLowerCase();
    const allowSet = new Set(input.allowedEmails.map((e) => e.trim().toLowerCase()));
    if (!allowSet.has(normalizedViewer)) {
      return { allowed: false, reason: 'email_not_allowed' };
    }
  }

  if (input.hasPassword && !input.passwordVerified && !isOwner) {
    return { allowed: false, reason: 'password_required' };
  }

  return { allowed: true };
}

export function normalizeAllowedEmails(rawList: string[]): string[] {
  const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
  const deduped = new Set<string>();
  for (const raw of rawList) {
    const clean = raw.trim().toLowerCase();
    if (clean && clean.length <= BLUEPRINT_CONSTRAINTS.EMAIL_MAX_LENGTH && emailRegex.test(clean)) {
      deduped.add(clean);
      if (deduped.size >= BLUEPRINT_CONSTRAINTS.ALLOWED_EMAILS_MAX) break;
    }
  }
  return Array.from(deduped);
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB'];
  let val = bytes;
  let idx = 0;
  while (val >= 1024 && idx < units.length - 1) {
    val /= 1024;
    idx += 1;
  }
  return `${val >= 100 || idx === 0 ? val.toFixed(0) : val.toFixed(1)} ${units[idx]}`;
}

export function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '0:00';
  const total = Math.round(seconds);
  const mins = Math.floor(total / 60);
  const secs = total % 60;
  return `${mins}:${secs.toString().padStart(2, '0')}`;
}

export const STREAM_MANIFEST_EXTENSIONS = ['.m3u8', '.mpd'] as const;

const BLOCKED_NON_VIDEO_EXTENSIONS = new Set([
  '.pdf',
  '.png',
  '.jpg',
  '.jpeg',
  '.gif',
  '.webp',
  '.svg',
  '.txt',
  '.csv',
  '.json',
  '.xml',
  '.zip',
  '.rar',
  '.7z',
  '.tar',
  '.gz',
  '.exe',
  '.dmg',
  '.apk',
  '.doc',
  '.docx',
  '.xls',
  '.xlsx',
  '.ppt',
  '.pptx',
  '.mp3',
  '.wav',
  '.aac',
  '.flac',
  '.html',
  '.htm',
]);

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const host = hostname.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return true;
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host === '::' ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }

  // IPv4 private / loopback / link-local ranges
  const ipv4Match = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4Match) {
    const [a, b] = [Number(ipv4Match[1]), Number(ipv4Match[2])];
    if (a === 127 || a === 10 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }

  // IPv6 ULA / link-local
  if (host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80:')) {
    return true;
  }

  return false;
}

export type RemoteVideoPlatform =
  | 'direct'
  | 'stream'
  | 'google_drive'
  | 'google_photos'
  | 'youtube'
  | 'facebook'
  | 'tiktok'
  | 'instagram'
  | 'twitter'
  | 'vimeo'
  | 'social'
  | 'webpage';

export interface RemoteUrlValidationResult {
  valid: boolean;
  normalizedUrl?: string;
  detectedExtension?: string;
  isStreamManifest?: boolean;
  platform?: RemoteVideoPlatform;
  platformLabel?: string;
  reason?: string;
}

export function detectRemoteVideoPlatform(urlObj: URL): {
  platform: RemoteVideoPlatform;
  platformLabel: string;
} {
  const host = urlObj.hostname.toLowerCase();
  const ext = extractFileExtension(urlObj.pathname);

  if (
    host === 'drive.google.com' ||
    host === 'drive.usercontent.google.com' ||
    (host === 'docs.google.com' && urlObj.pathname.includes('/file/'))
  ) {
    return { platform: 'google_drive', platformLabel: 'Google Drive' };
  }

  if (
    host === 'photos.google.com' ||
    host === 'photos.app.goo.gl' ||
    host === 'video-downloads.googleusercontent.com' ||
    host === 'lh3.googleusercontent.com'
  ) {
    return { platform: 'google_photos', platformLabel: 'Google รูปภาพ (Google Photos)' };
  }

  if (
    host === 'youtube.com' ||
    host.endsWith('.youtube.com') ||
    host === 'youtu.be'
  ) {
    return { platform: 'youtube', platformLabel: 'YouTube' };
  }

  if (host === 'facebook.com' || host.endsWith('.facebook.com') || host === 'fb.watch') {
    return { platform: 'facebook', platformLabel: 'Facebook' };
  }

  if (host === 'tiktok.com' || host.endsWith('.tiktok.com')) {
    return { platform: 'tiktok', platformLabel: 'TikTok' };
  }

  if (host === 'instagram.com' || host.endsWith('.instagram.com')) {
    return { platform: 'instagram', platformLabel: 'Instagram' };
  }

  if (host === 'x.com' || host === 'twitter.com' || host.endsWith('.twitter.com')) {
    return { platform: 'twitter', platformLabel: 'X (Twitter)' };
  }

  if (host === 'vimeo.com' || host.endsWith('.vimeo.com')) {
    return { platform: 'vimeo', platformLabel: 'Vimeo' };
  }

  if (
    host.endsWith('dailymotion.com') ||
    host === 'dai.ly' ||
    host.endsWith('reddit.com') ||
    host === 'v.redd.it' ||
    host.endsWith('threads.net') ||
    host.endsWith('streamable.com') ||
    host.endsWith('twitch.tv') ||
    host.endsWith('bilibili.com')
  ) {
    return { platform: 'social', platformLabel: host.replace(/^www\./, '') };
  }

  if ((STREAM_MANIFEST_EXTENSIONS as readonly string[]).includes(ext)) {
    return { platform: 'stream', platformLabel: `สตรีม (${ext})` };
  }

  if ((ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(ext)) {
    return { platform: 'direct', platformLabel: `ไฟล์วิดีโอ (${ext})` };
  }

  return { platform: 'webpage', platformLabel: 'URL วิดีโอ / เว็บเพจ' };
}

/**
 * Validates any remote video URL (direct video containers, HLS .m3u8, DASH .mpd,
 * Google Drive, Google Photos, YouTube, and social media video URLs) while blocking
 * SSRF private hosts and explicit non-video file extensions.
 */
export function validateRemoteVideoUrl(rawUrl: string): RemoteUrlValidationResult {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { valid: false, reason: 'กรุณาระบุ URL ของไฟล์วิดีโอที่ต้องการนำเข้า' };
  }

  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return { valid: false, reason: 'รูปแบบ URL ไม่ถูกต้อง กรุณาระบุลิงก์ขึ้นต้นด้วย https:// หรือ http://' };
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: 'รองรับเฉพาะโปรโตคอล http:// หรือ https:// เท่านั้น' };
  }

  if (isPrivateOrLoopbackHost(parsed.hostname)) {
    return {
      valid: false,
      reason: 'ไม่อนุญาตให้ดึงไฟล์จากที่อยู่เครือข่ายภายในหรือ localhost เพื่อความปลอดภัย',
    };
  }

  const ext = extractFileExtension(parsed.pathname);
  const { platform, platformLabel } = detectRemoteVideoPlatform(parsed);
  const isKnownPlatform =
    platform !== 'webpage' && platform !== 'direct' && platform !== 'stream';

  if (!isKnownPlatform && ext && BLOCKED_NON_VIDEO_EXTENSIONS.has(ext)) {
    return {
      valid: false,
      reason: `URL ชี้ไปยังไฟล์สกุล "${ext}" ซึ่งไม่ใช่วิดีโอ ระบบรองรับเฉพาะลิงก์วิดีโอเท่านั้น`,
    };
  }

  const isManifest = (STREAM_MANIFEST_EXTENSIONS as readonly string[]).includes(ext);
  return {
    valid: true,
    normalizedUrl: parsed.toString(),
    detectedExtension: ext || '.mp4',
    isStreamManifest: isManifest,
    platform,
    platformLabel,
  };
}

export function extractGoogleDriveFileId(rawUrl: string): string | null {
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase();
    if (
      host !== 'drive.google.com' &&
      host !== 'drive.usercontent.google.com' &&
      host !== 'docs.google.com'
    ) {
      return null;
    }
    const idParam = parsed.searchParams.get('id');
    if (idParam && /^[a-zA-Z0-9_-]{10,}$/.test(idParam)) {
      return idParam;
    }
    const pathMatch = parsed.pathname.match(/\/(?:file\/d|d)\/([a-zA-Z0-9_-]{10,})/);
    if (pathMatch?.[1]) {
      return pathMatch[1];
    }
    return null;
  } catch {
    return null;
  }
}

export function extractGoogleDriveConfirmUrl(html: string, fallbackFileId: string): string | null {
  const formActionMatch = html.match(/<form[^>]+id=["']download-form["'][^>]+action=["']([^"']+)["']/i)
    || html.match(/action=["'](https:\/\/drive\.usercontent\.google\.com\/download[^"']*)["']/i);
  if (!formActionMatch?.[1]) {
    const confirmMatch = html.match(/confirm=([0-9A-Za-z_-]+)/);
    const uuidMatch = html.match(/uuid=([0-9A-Za-z_-]+)/);
    if (confirmMatch?.[1]) {
      const params = new URLSearchParams({
        id: fallbackFileId,
        export: 'download',
        confirm: confirmMatch[1],
      });
      if (uuidMatch?.[1]) params.set('uuid', uuidMatch[1]);
      return `https://drive.usercontent.google.com/download?${params.toString()}`;
    }
    return null;
  }

  const actionUrl = formActionMatch[1].replace(/&amp;/g, '&');
  const url = new URL(actionUrl.startsWith('http') ? actionUrl : `https://drive.usercontent.google.com${actionUrl}`);
  const hiddenInputRegex = /<input[^>]+type=["']hidden["'][^>]*>/gi;
  const inputs = html.match(hiddenInputRegex) || [];
  for (const tag of inputs) {
    const nameMatch = tag.match(/name=["']([^"']+)["']/i);
    const valueMatch = tag.match(/value=["']([^"']*)["']/i);
    if (nameMatch?.[1]) {
      url.searchParams.set(nameMatch[1], valueMatch?.[1] || '');
    }
  }
  if (!url.searchParams.get('id')) url.searchParams.set('id', fallbackFileId);
  if (!url.searchParams.get('export')) url.searchParams.set('export', 'download');
  if (!url.searchParams.get('confirm')) url.searchParams.set('confirm', 't');
  return url.toString();
}

export function extractGooglePhotosMediaUrls(html: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addCandidate = (url: string) => {
    const clean = url.replace(/\\u003d/gi, '=').replace(/\\u0026/gi, '&').replace(/&amp;/g, '&').replace(/\\\//g, '/').trim();
    if (clean.startsWith('https://') && !seen.has(clean)) {
      seen.add(clean);
      candidates.push(clean);
    }
  };

  // 1. Direct video-downloads.googleusercontent.com URLs embedded by Google Photos
  const downloadMatches = html.match(/https:\/\/video-downloads\.googleusercontent\.com\/[A-Za-z0-9_/?=&.%-]+/g) || [];
  for (const m of downloadMatches) {
    addCandidate(m);
  }

  // 2. OpenGraph video meta tags
  const ogMatches = html.match(/<meta[^>]+property=["']og:video(?::secure_url)?["'][^>]+content=["']([^"']+)["']/gi) || [];
  for (const tag of ogMatches) {
    const contentMatch = tag.match(/content=["']([^"']+)["']/i);
    if (contentMatch?.[1]) addCandidate(contentMatch[1]);
  }

  // 3. Google Photos lh3.googleusercontent.com media tokens -> append video rendition modifiers (=dv / =m37 / =m22 / =m18)
  const lh3Matches = html.match(/https:\/\/lh3\.googleusercontent\.com\/(?:pw\/)?[A-Za-z0-9_-]{20,}(?:=[A-Za-z0-9_-]+)?/g) || [];
  for (const raw of lh3Matches) {
    const base = raw.split('=')[0];
    // Skip tiny user avatar thumbnails or icon paths
    if (base.includes('/a/')) continue;
    addCandidate(`${base}=dv`);
    addCandidate(`${base}=m37`);
    addCandidate(`${base}=m22`);
    addCandidate(`${base}=m18`);
  }

  return candidates;
}

export function extractHtmlOgVideoUrls(html: string, baseUrl: string): string[] {
  const candidates: string[] = [];
  const seen = new Set<string>();
  const addUrl = (raw: string) => {
    try {
      const resolved = new URL(raw.replace(/&amp;/g, '&'), baseUrl).toString();
      if ((resolved.startsWith('https://') || resolved.startsWith('http://')) && !seen.has(resolved)) {
        seen.add(resolved);
        candidates.push(resolved);
      }
    } catch {
      // Ignore malformed URLs
    }
  };

  const metaRegex = /<meta[^>]+(?:property|name)=["'](?:og:video(?::secure_url|:url)?|twitter:player:stream)["'][^>]+content=["']([^"']+)["']/gi;
  let m: RegExpExecArray | null;
  while ((m = metaRegex.exec(html)) !== null) {
    if (m[1]) addUrl(m[1]);
  }

  const videoTagRegex = /<(?:video|source)[^>]+src=["']([^"']+)["']/gi;
  while ((m = videoTagRegex.exec(html)) !== null) {
    if (m[1] && !m[1].startsWith('blob:')) addUrl(m[1]);
  }

  return candidates;
}

export function isValidVideoContentType(contentType: string, urlPath: string): boolean {
  const mime = contentType.split(';')[0].trim().toLowerCase();
  const ext = extractFileExtension(urlPath);
  if (mime.startsWith('video/')) return true;
  if (
    mime === 'application/vnd.apple.mpegurl' ||
    mime === 'application/x-mpegurl' ||
    mime === 'audio/mpegurl' ||
    mime === 'application/dash+xml' ||
    mime === 'application/mp4'
  ) {
    return true;
  }
  if (
    (mime === '' || mime === 'application/octet-stream' || mime === 'binary/octet-stream') &&
    ((ALLOWED_VIDEO_EXTENSIONS as readonly string[]).includes(ext) ||
      (STREAM_MANIFEST_EXTENSIONS as readonly string[]).includes(ext))
  ) {
    return true;
  }
  return false;
}

export interface UploadProgressMetrics {
  uploadedBytes: number;
  totalBytes: number;
  remainingBytes: number;
  uploadedPercent: number;
  remainingPercent: number;
}

/**
 * Computes consistent uploaded vs remaining percentages and byte counts for the upload progress bar.
 */
export function calculateUploadProgressMetrics(
  uploadedBytes: number,
  totalBytes: number,
): UploadProgressMetrics {
  const safeTotal = Number.isFinite(totalBytes) && totalBytes > 0 ? Math.round(totalBytes) : 0;
  const clampedUploaded =
    safeTotal > 0
      ? Math.min(safeTotal, Math.max(0, Math.round(Number.isFinite(uploadedBytes) ? uploadedBytes : 0)))
      : 0;
  const remainingBytes = Math.max(0, safeTotal - clampedUploaded);

  let uploadedPercent = 0;
  if (safeTotal > 0) {
    if (clampedUploaded >= safeTotal) {
      uploadedPercent = 100;
    } else {
      const pct = Math.round((clampedUploaded / safeTotal) * 100);
      uploadedPercent = clampedUploaded > 0 && pct === 0 ? 1 : pct === 100 ? 99 : pct;
    }
  }

  return {
    uploadedBytes: clampedUploaded,
    totalBytes: safeTotal,
    remainingBytes,
    uploadedPercent,
    remainingPercent: 100 - uploadedPercent,
  };
}
