import { execFile } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pipeline } from 'node:stream/promises';
import { Readable } from 'node:stream';
import { promisify } from 'node:util';
import {
  extractGoogleDriveConfirmUrl,
  extractGoogleDriveFileId,
  extractGooglePhotosMediaUrls,
  extractHtmlOgVideoUrls,
  hasValidVideoMagicBytes,
  isValidVideoContentType,
  validateRemoteVideoUrl,
} from './vaultValidation.ts';

const execFileAsync = promisify(execFile);

const BROWSER_UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';

export interface ResolvedRemoteVideoResult {
  filePath: string;
  fileName: string;
  title?: string;
  mimeType: string;
  extension: string;
  fileSizeBytes: number;
  platformLabel: string;
}

function sanitizeFileName(raw: string, fallbackExt = '.mp4'): string {
  const cleaned = raw.replace(/[\\/:*?"<>|]/g, '_').trim();
  if (!cleaned) return `remote_video${fallbackExt}`;
  return cleaned.includes('.') ? cleaned : `${cleaned}${fallbackExt}`;
}

function parseContentDispositionFilename(header: string | null): string | null {
  if (!header) return null;
  const utf8Match = header.match(/filename\*\s*=\s*UTF-8''([^;]+)/i);
  if (utf8Match?.[1]) {
    try {
      return decodeURIComponent(utf8Match[1].trim().replace(/^["']|["']$/g, ''));
    } catch {
      return utf8Match[1].trim();
    }
  }
  const plainMatch = header.match(/filename\s*=\s*["']?([^"';]+)["']?/i);
  return plainMatch?.[1]?.trim() || null;
}

function extractHtmlTitle(html: string): string | null {
  const ogTitle = html.match(/<meta[^>]+property=["']og:title["'][^>]+content=["']([^"']+)["']/i);
  if (ogTitle?.[1]) return ogTitle[1].trim();
  const titleTag = html.match(/<title[^>]*>([^<]+)<\/title>/i);
  if (titleTag?.[1]) return titleTag[1].trim();
  return null;
}

async function ensureYtDlpBinary(rootDir: string): Promise<string> {
  const binPath = path.join(rootDir, 'bin', 'yt-dlp');
  if (fs.existsSync(binPath)) return binPath;
  fs.mkdirSync(path.dirname(binPath), { recursive: true });
  const resp = await fetch('https://github.com/yt-dlp/yt-dlp/releases/latest/download/yt-dlp', {
    redirect: 'follow',
    signal: AbortSignal.timeout(30_000),
  });
  if (!resp.ok || !resp.body) {
    throw new Error(`ไม่สามารถดาวน์โหลดตัวแยกวิดีโอ yt-dlp ได้ (HTTP ${resp.status})`);
  }
  const tmpPath = `${binPath}.tmp`;
  const writer = fs.createWriteStream(tmpPath);
  await pipeline(Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream), writer);
  fs.chmodSync(tmpPath, 0o755);
  fs.renameSync(tmpPath, binPath);
  return binPath;
}

async function streamDirectMediaToFile(
  url: string,
  destPath: string,
  extraHeaders: Record<string, string> = {},
): Promise<{ contentType: string; fileName: string | null; fileSizeBytes: number }> {
  const resp = await fetch(url, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(90_000),
    headers: {
      'User-Agent': BROWSER_UA,
      ...extraHeaders,
    },
  });

  if (!resp.ok || !resp.body) {
    await resp.body?.cancel();
    throw new Error(`HTTP ${resp.status}`);
  }

  const contentType = (resp.headers.get('content-type') || '').toLowerCase();
  const finalPath = new URL(resp.url || url).pathname;

  if (
    contentType.includes('text/html') ||
    contentType.includes('application/pdf') ||
    contentType.startsWith('image/')
  ) {
    await resp.body.cancel();
    throw new Error(`NON_VIDEO_CONTENT:${contentType}`);
  }

  if (!isValidVideoContentType(contentType, finalPath) && !contentType.includes('octet-stream')) {
    await resp.body.cancel();
    throw new Error(`NON_VIDEO_CONTENT:${contentType}`);
  }

  try {
    const writer = fs.createWriteStream(destPath);
    await pipeline(Readable.fromWeb(resp.body as unknown as import('node:stream/web').ReadableStream), writer);

    const stats = fs.statSync(destPath);
    if (stats.size < 512) {
      throw new Error('ไฟล์วิดีโอที่ได้รับมีขนาดเล็กผิดปกติ');
    }

    const fd = fs.openSync(destPath, 'r');
    const headerBuf = Buffer.alloc(16);
    fs.readSync(fd, headerBuf, 0, 16, 0);
    fs.closeSync(fd);

    const ext = path.extname(destPath).toLowerCase() || '.mp4';
    if (!hasValidVideoMagicBytes(headerBuf, ext)) {
      throw new Error('โครงสร้างไบต์ของไฟล์จาก URL ไม่ตรงกับไฟล์วิดีโอ');
    }

    return {
      contentType: contentType.split(';')[0].trim() || 'video/mp4',
      fileName: parseContentDispositionFilename(resp.headers.get('content-disposition')),
      fileSizeBytes: stats.size,
    };
  } catch (err) {
    if (fs.existsSync(destPath)) {
      try {
        fs.unlinkSync(destPath);
      } catch {
        // Ignore cleanup failure
      }
    }
    throw err;
  }
}

async function resolveWithYtDlp(
  rawUrl: string,
  uploadsDir: string,
  rootDir: string,
  videoId: string,
  cookiesText?: string,
): Promise<ResolvedRemoteVideoResult> {
  const ytDlpPath = await ensureYtDlpBinary(rootDir);
  const outTemplate = path.join(uploadsDir, `${videoId}_ytdlp.%(ext)s`);

  let tempCookiePath: string | null = null;
  const envCookiePath = process.env.YTDLP_COOKIES_PATH;
  if (cookiesText && cookiesText.trim().length > 0) {
    tempCookiePath = path.join(uploadsDir, `${videoId}_cookies_${crypto.randomBytes(4).toString('hex')}.txt`);
    fs.writeFileSync(tempCookiePath, cookiesText.trim() + '\n', 'utf8');
  } else if (envCookiePath && fs.existsSync(envCookiePath)) {
    tempCookiePath = envCookiePath;
  }

  const args = [
    ytDlpPath,
    '--no-playlist',
    '--no-warnings',
    '--js-runtimes',
    'node',
    '--max-filesize',
    '1G',
    '-f',
    'bv*[ext=mp4]+ba[ext=m4a]/b[ext=mp4]/bv*+ba/b',
    '--merge-output-format',
    'mp4',
    '--print',
    'after_move:filepath',
    '--print',
    'title',
    '-o',
    outTemplate,
  ];

  if (tempCookiePath) {
    args.push('--cookies', tempCookiePath);
  }
  args.push(rawUrl);

  try {
    const { stdout } = await execFileAsync('python3', args, {
      timeout: 120_000,
      maxBuffer: 8 * 1024 * 1024,
    });
    const lines = stdout
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    // `--print title` prints before `after_move:filepath` or vice-versa; find the existing path
    let resolvedFile = lines.find((l) => l.startsWith(uploadsDir) && fs.existsSync(l));
    if (!resolvedFile) {
      const prefix = `${videoId}_ytdlp.`;
      const match = fs.readdirSync(uploadsDir).find((f) => f.startsWith(prefix) && !f.endsWith('.part'));
      if (match) resolvedFile = path.join(uploadsDir, match);
    }
    if (!resolvedFile || !fs.existsSync(resolvedFile)) {
      throw new Error('ไม่พบไฟล์วิดีโอหลังจากดึงข้อมูลด้วยตัวแยกสตรีม');
    }

    const titleLine = lines.find((l) => l !== resolvedFile && !l.startsWith('/'));
    const stats = fs.statSync(resolvedFile);
    const ext = path.extname(resolvedFile).toLowerCase() || '.mp4';

    return {
      filePath: resolvedFile,
      fileName: sanitizeFileName(titleLine || `${videoId}${ext}`, ext),
      title: titleLine,
      mimeType: ext === '.webm' ? 'video/webm' : ext === '.mkv' ? 'video/x-matroska' : 'video/mp4',
      extension: ext,
      fileSizeBytes: stats.size,
      platformLabel: 'Social / Video URL',
    };
  } finally {
    if (tempCookiePath && cookiesText && fs.existsSync(tempCookiePath)) {
      try {
        fs.unlinkSync(tempCookiePath);
      } catch {
        // Ignore
      }
    }
  }
}

async function resolveYouTubeViaPublicApi(
  rawUrl: string,
  destPath: string,
): Promise<ResolvedRemoteVideoResult | null> {
  let videoIdMatch: string | null = null;
  try {
    const parsed = new URL(rawUrl);
    if (parsed.hostname === 'youtu.be') {
      videoIdMatch = parsed.pathname.slice(1).split('/')[0] || null;
    } else if (parsed.pathname.startsWith('/shorts/')) {
      videoIdMatch = parsed.pathname.split('/')[2] || null;
    } else {
      videoIdMatch = parsed.searchParams.get('v');
    }
  } catch {
    return null;
  }
  if (!videoIdMatch || !/^[a-zA-Z0-9_-]{6,20}$/.test(videoIdMatch)) return null;

  const cobaltUrl = process.env.COBALT_API_URL;
  if (cobaltUrl) {
    try {
      const r = await fetch(cobaltUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({ url: rawUrl, videoQuality: '1080' }),
        signal: AbortSignal.timeout(10_000),
      });
      if (r.ok) {
        const j = (await r.json()) as { url?: string; filename?: string };
        if (j.url) {
          const downloaded = await streamDirectMediaToFile(j.url, destPath);
          return {
            filePath: destPath,
            fileName: sanitizeFileName(j.filename || downloaded.fileName || `youtube_${videoIdMatch}.mp4`),
            mimeType: downloaded.contentType,
            extension: '.mp4',
            fileSizeBytes: downloaded.fileSizeBytes,
            platformLabel: 'YouTube',
          };
        }
      }
    } catch {
      // Fall through to Invidious/Piped lookup
    }
  }

  try {
    const instRes = await fetch('https://api.invidious.io/instances.json?sort_by=health', {
      signal: AbortSignal.timeout(5000),
    });
    if (instRes.ok) {
      const instances = (await instRes.json()) as Array<[string, { api?: boolean; type?: string; uri?: string }]>;
      const hosts = instances
        .filter((item) => item[1]?.api && item[1]?.type === 'https' && item[1]?.uri)
        .slice(0, 5)
        .map((item) => item[1].uri!);

      for (const host of hosts) {
        try {
          const infoRes = await fetch(`${host}/api/v1/videos/${videoIdMatch}`, {
            signal: AbortSignal.timeout(6000),
          });
          if (!infoRes.ok) continue;
          const info = (await infoRes.json()) as {
            title?: string;
            formatStreams?: Array<{ url?: string; container?: string; qualityLabel?: string }>;
          };
          const mp4Stream =
            info.formatStreams?.find((s) => s.container === 'mp4' && s.qualityLabel?.includes('720')) ||
            info.formatStreams?.find((s) => s.container === 'mp4') ||
            info.formatStreams?.[0];
          if (mp4Stream?.url) {
            const downloaded = await streamDirectMediaToFile(mp4Stream.url, destPath);
            return {
              filePath: destPath,
              fileName: sanitizeFileName(info.title || `youtube_${videoIdMatch}.mp4`),
              title: info.title,
              mimeType: downloaded.contentType,
              extension: '.mp4',
              fileSizeBytes: downloaded.fileSizeBytes,
              platformLabel: 'YouTube',
            };
          }
        } catch {
          // Try next host
        }
      }
    }
  } catch {
    // Ignore instance list failure
  }

  return null;
}

async function resolveGoogleDriveVideo(
  rawUrl: string,
  uploadsDir: string,
  rootDir: string,
  videoId: string,
): Promise<ResolvedRemoteVideoResult> {
  const fileId = extractGoogleDriveFileId(rawUrl);
  const destPath = path.join(uploadsDir, `${videoId}_gdrive.mp4`);

  if (fileId) {
    const directDownloadUrl = `https://drive.usercontent.google.com/download?id=${encodeURIComponent(fileId)}&export=download&confirm=t`;
    const firstResp = await fetch(directDownloadUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(60_000),
      headers: { 'User-Agent': BROWSER_UA },
    });

    const finalUrl = firstResp.url || directDownloadUrl;
    if (finalUrl.includes('accounts.google.com')) {
      await firstResp.body?.cancel();
      throw new Error(
        'ไฟล์ Google Drive นี้ตั้งค่าเป็นส่วนตัว กรุณาเปลี่ยนสิทธิ์แชร์เป็น "ทุกคนที่มีลิงก์" (Anyone with the link) ก่อนนำเข้า',
      );
    }

    const contentType = (firstResp.headers.get('content-type') || '').toLowerCase();
    const setCookies = firstResp.headers.getSetCookie?.() || [];
    const cookieHeader = setCookies.map((c) => c.split(';')[0]).join('; ');

    if (contentType.includes('text/html')) {
      const html = await firstResp.text();
      if (html.includes('accounts.google.com/ServiceLogin') || html.includes('Request access')) {
        throw new Error(
          'ไม่สามารถเข้าถึงไฟล์ Google Drive ได้ กรุณาตั้งค่าแชร์ไฟล์เป็น "ทุกคนที่มีลิงก์" (Anyone with the link)',
        );
      }

      const confirmUrl = extractGoogleDriveConfirmUrl(html, fileId);
      if (confirmUrl) {
        const confirmed = await streamDirectMediaToFile(
          confirmUrl,
          destPath,
          cookieHeader ? { Cookie: cookieHeader } : {},
        );
        const pageTitle = extractHtmlTitle(html)?.replace(/\s*-\s*Google Drive$/i, '').trim();
        const fileName = sanitizeFileName(confirmed.fileName || pageTitle || `gdrive_${fileId}.mp4`);
        const ext = path.extname(fileName).toLowerCase() || '.mp4';
        return {
          filePath: destPath,
          fileName,
          title: pageTitle || fileName.replace(/\.[^.]+$/, ''),
          mimeType: confirmed.contentType,
          extension: ext,
          fileSizeBytes: confirmed.fileSizeBytes,
          platformLabel: 'Google Drive',
        };
      }
    } else if (firstResp.ok && firstResp.body) {
      if (contentType.startsWith('image/') || contentType.includes('application/pdf')) {
        await firstResp.body.cancel();
        throw new Error(`ไฟล์บน Google Drive เป็นชนิด "${contentType}" ซึ่งไม่ใช่วิดีโอ`);
      }
      const writer = fs.createWriteStream(destPath);
      await pipeline(Readable.fromWeb(firstResp.body as unknown as import('node:stream/web').ReadableStream), writer);
      const stats = fs.statSync(destPath);
      const cdName = parseContentDispositionFilename(firstResp.headers.get('content-disposition'));
      const ext = path.extname(cdName || '').toLowerCase() || '.mp4';
      const fd = fs.openSync(destPath, 'r');
      const hdr = Buffer.alloc(16);
      fs.readSync(fd, hdr, 0, 16, 0);
      fs.closeSync(fd);
      if (hasValidVideoMagicBytes(hdr, ext)) {
        const fileName = sanitizeFileName(cdName || `gdrive_${fileId}${ext}`, ext);
        return {
          filePath: destPath,
          fileName,
          title: fileName.replace(/\.[^.]+$/, ''),
          mimeType: contentType.startsWith('video/') ? contentType.split(';')[0] : 'video/mp4',
          extension: ext,
          fileSizeBytes: stats.size,
          platformLabel: 'Google Drive',
        };
      }
    } else {
      await firstResp.body?.cancel();
    }
  }

  // Fallback to yt-dlp for Google Drive preview links
  const ytdlpResult = await resolveWithYtDlp(rawUrl, uploadsDir, rootDir, videoId);
  return { ...ytdlpResult, platformLabel: 'Google Drive' };
}

async function resolveGooglePhotosVideo(
  rawUrl: string,
  uploadsDir: string,
  rootDir: string,
  videoId: string,
): Promise<ResolvedRemoteVideoResult> {
  const destPath = path.join(uploadsDir, `${videoId}_gphotos.mp4`);

  // Direct video-downloads URL
  if (rawUrl.includes('video-downloads.googleusercontent.com') || rawUrl.includes('lh3.googleusercontent.com')) {
    const directUrl = rawUrl.includes('lh3.googleusercontent.com') && !rawUrl.includes('=')
      ? `${rawUrl}=m37`
      : rawUrl;
    try {
      const dl = await streamDirectMediaToFile(directUrl, destPath);
      const fileName = sanitizeFileName(dl.fileName || `google_photos_${videoId}.mp4`);
      return {
        filePath: destPath,
        fileName,
        title: fileName.replace(/\.[^.]+$/, ''),
        mimeType: dl.contentType,
        extension: '.mp4',
        fileSizeBytes: dl.fileSizeBytes,
        platformLabel: 'Google รูปภาพ (Google Photos)',
      };
    } catch {
      // Fall through to HTML share parsing / yt-dlp
    }
  }

  const pageResp = await fetch(rawUrl, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(20_000),
    headers: {
      'User-Agent': BROWSER_UA,
      'Accept-Language': 'th,en;q=0.9',
    },
  });

  if (pageResp.url.includes('accounts.google.com')) {
    await pageResp.body?.cancel();
    throw new Error(
      'ลิงก์ Google รูปภาพนี้ตั้งค่าเป็นส่วนตัว กรุณากด "แชร์ > สร้างลิงก์" ที่เปิดให้ผู้มีลิงก์เข้าชมได้ก่อนนำเข้า',
    );
  }

  const ct = (pageResp.headers.get('content-type') || '').toLowerCase();
  if (ct.startsWith('video/') && pageResp.body) {
    const writer = fs.createWriteStream(destPath);
    await pipeline(Readable.fromWeb(pageResp.body as unknown as import('node:stream/web').ReadableStream), writer);
    const stats = fs.statSync(destPath);
    return {
      filePath: destPath,
      fileName: `google_photos_${videoId}.mp4`,
      title: `วิดีโอจาก Google รูปภาพ`,
      mimeType: ct.split(';')[0],
      extension: '.mp4',
      fileSizeBytes: stats.size,
      platformLabel: 'Google รูปภาพ (Google Photos)',
    };
  }

  const html = await pageResp.text();
  const pageTitle = extractHtmlTitle(html)
    ?.replace(/\s*-\s*Google Photos$/i, '')
    .replace(/\s*-\s*Google รูปภาพ$/i, '')
    .trim();

  const candidates = extractGooglePhotosMediaUrls(html);
  for (const candidateUrl of candidates) {
    try {
      const dl = await streamDirectMediaToFile(candidateUrl, destPath);
      const fileName = sanitizeFileName(dl.fileName || pageTitle || `google_photos_${videoId}.mp4`);
      return {
        filePath: destPath,
        fileName,
        title: pageTitle && pageTitle !== 'Google Photos' ? pageTitle : 'วิดีโอจาก Google รูปภาพ',
        mimeType: dl.contentType,
        extension: '.mp4',
        fileSizeBytes: dl.fileSizeBytes,
        platformLabel: 'Google รูปภาพ (Google Photos)',
      };
    } catch {
      if (fs.existsSync(destPath)) {
        try {
          fs.unlinkSync(destPath);
        } catch {
          // Ignore
        }
      }
    }
  }

  try {
    const ytdlpRes = await resolveWithYtDlp(rawUrl, uploadsDir, rootDir, videoId);
    return { ...ytdlpRes, platformLabel: 'Google รูปภาพ (Google Photos)' };
  } catch {
    throw new Error(
      'ไม่พบไฟล์วิดีโอในลิงก์ Google รูปภาพนี้ (อาจเป็นภาพนิ่ง หรือลิงก์ยังไม่ได้เปิดแชร์สาธารณะ/ผู้มีลิงก์)',
    );
  }
}

export async function resolveAndDownloadRemoteVideo(params: {
  rawUrl: string;
  videoId: string;
  uploadsDir: string;
  rootDir: string;
  cookiesText?: string;
}): Promise<ResolvedRemoteVideoResult> {
  const urlCheck = validateRemoteVideoUrl(params.rawUrl);
  if (!urlCheck.valid || !urlCheck.normalizedUrl) {
    throw new Error(urlCheck.reason || 'ลิงก์วิดีโอไม่ถูกต้อง');
  }

  const targetUrl = urlCheck.normalizedUrl;
  const platform = urlCheck.platform || 'webpage';
  const platformLabel = urlCheck.platformLabel || 'URL วิดีโอ';

  if (platform === 'google_drive') {
    return resolveGoogleDriveVideo(targetUrl, params.uploadsDir, params.rootDir, params.videoId);
  }

  if (platform === 'google_photos') {
    return resolveGooglePhotosVideo(targetUrl, params.uploadsDir, params.rootDir, params.videoId);
  }

  if (
    platform === 'youtube' ||
    platform === 'facebook' ||
    platform === 'tiktok' ||
    platform === 'instagram' ||
    platform === 'twitter' ||
    platform === 'vimeo' ||
    platform === 'social'
  ) {
    const destMp4 = path.join(params.uploadsDir, `${params.videoId}_social.mp4`);
    try {
      const ytdlpRes = await resolveWithYtDlp(
        targetUrl,
        params.uploadsDir,
        params.rootDir,
        params.videoId,
        params.cookiesText,
      );
      return { ...ytdlpRes, platformLabel };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);

      // YouTube cloud-datacenter bot protection fallback
      if (platform === 'youtube') {
        const fallbackRes = await resolveYouTubeViaPublicApi(targetUrl, destMp4);
        if (fallbackRes) return fallbackRes;

        if (msg.includes('not a bot') || msg.includes('Sign in')) {
          throw new Error(
            'YouTube ตรวจสอบยืนยันบอตจาก IP ของคลาวด์เซิร์ฟเวอร์ — สามารถวาง Cookies (รูปแบบ Netscape cookies.txt) ในช่อง "คุกกี้เสริม" แล้วกดนำเข้าใหม่ หรือใช้ลิงก์ Google Drive / Google รูปภาพ / ลิงก์ MP4 แทนได้ทันที',
          );
        }
      }

      // Social page OpenGraph / <video> fallback (e.g. public posts with direct og:video)
      try {
        const htmlResp = await fetch(targetUrl, {
          redirect: 'follow',
          signal: AbortSignal.timeout(12_000),
          headers: { 'User-Agent': BROWSER_UA },
        });
        const ct = (htmlResp.headers.get('content-type') || '').toLowerCase();
        if (ct.includes('text/html')) {
          const html = await htmlResp.text();
          const candidates = extractHtmlOgVideoUrls(html, htmlResp.url || targetUrl);
          for (const candidate of candidates) {
            try {
              const dl = await streamDirectMediaToFile(candidate, destMp4);
              const pageTitle = extractHtmlTitle(html);
              return {
                filePath: destMp4,
                fileName: sanitizeFileName(dl.fileName || pageTitle || `${platform}_${params.videoId}.mp4`),
                title: pageTitle || undefined,
                mimeType: dl.contentType,
                extension: '.mp4',
                fileSizeBytes: dl.fileSizeBytes,
                platformLabel,
              };
            } catch {
              // Try next OG video URL
            }
          }
        } else {
          await htmlResp.body?.cancel();
        }
      } catch {
        // Ignore HTML fallback error
      }

      throw new Error(
        `ไม่สามารถดึงวิดีโอจาก ${platformLabel} ได้ (ลิงก์อาจตั้งเป็นส่วนตัว ถูกลบ หรือต้องใช้ Cookies ในการเข้าถึง)`,
      );
    }
  }

  // Direct video file, manifest (.m3u8/.mpd), or generic webpage embedding video
  let probeResp = await fetch(targetUrl, {
    method: 'GET',
    redirect: 'follow',
    signal: AbortSignal.timeout(15_000),
    headers: { 'User-Agent': BROWSER_UA, Range: 'bytes=0-65535' },
  });

  // Some CDNs reject Range headers (400/403/405/416); retry without Range before failing
  if (
    probeResp.status === 400 ||
    probeResp.status === 403 ||
    probeResp.status === 405 ||
    probeResp.status === 416
  ) {
    await probeResp.body?.cancel();
    probeResp = await fetch(targetUrl, {
      method: 'GET',
      redirect: 'follow',
      signal: AbortSignal.timeout(15_000),
      headers: { 'User-Agent': BROWSER_UA },
    });
  }

  if (!probeResp.ok && probeResp.status !== 206) {
    const status = probeResp.status;
    await probeResp.body?.cancel();
    // Last attempt via yt-dlp in case the host requires extractor headers
    try {
      return await resolveWithYtDlp(
        targetUrl,
        params.uploadsDir,
        params.rootDir,
        params.videoId,
        params.cookiesText,
      );
    } catch {
      throw new Error(`ไม่สามารถดึงวิดีโอจาก URL ปลายทางได้ (HTTP ${status})`);
    }
  }

  const contentType = (probeResp.headers.get('content-type') || '').toLowerCase();
  const finalUrl = probeResp.url || targetUrl;
  const finalPathname = new URL(finalUrl).pathname;
  const isManifestStream =
    urlCheck.isStreamManifest ||
    contentType.includes('mpegurl') ||
    contentType.includes('dash+xml');

  if (isValidVideoContentType(contentType, finalPathname)) {
    await probeResp.body?.cancel();
    const ext = isManifestStream ? '.mp4' : urlCheck.detectedExtension || '.mp4';
    const destPath = path.join(params.uploadsDir, `${params.videoId}_remote${ext}`);

    if (!isManifestStream) {
      try {
        const dl = await streamDirectMediaToFile(finalUrl, destPath);
        const baseName = dl.fileName || path.basename(finalPathname) || `remote_${params.videoId}${ext}`;
        const finalExt = path.extname(baseName).toLowerCase() || ext;
        return {
          filePath: destPath,
          fileName: sanitizeFileName(baseName, finalExt),
          title: baseName.replace(/\.[^.]+$/, ''),
          mimeType: dl.contentType,
          extension: finalExt,
          fileSizeBytes: dl.fileSizeBytes,
          platformLabel,
        };
      } catch (directErr) {
        if (fs.existsSync(destPath)) {
          try {
            fs.unlinkSync(destPath);
          } catch {
            // Ignore cleanup
          }
        }
        try {
          return await resolveWithYtDlp(
            finalUrl,
            params.uploadsDir,
            params.rootDir,
            params.videoId,
            params.cookiesText,
          );
        } catch {
          const reason =
            directErr instanceof Error && !directErr.message.startsWith('Command failed')
              ? directErr.message
              : 'เซิร์ฟเวอร์ปลายทางปฏิเสธการดาวน์โหลดหรือไฟล์ไม่ใช่วิดีโอที่รองรับ';
          throw new Error(`ดึงไฟล์วิดีโอจาก URL ไม่สำเร็จ: ${reason}`);
        }
      }
    }

    // Stream manifests (.m3u8 / .mpd): fast remux first, then yt-dlp fallback
    try {
      await execFileAsync(
        'ffmpeg',
        [
          '-y',
          '-user_agent',
          BROWSER_UA,
          '-reconnect',
          '1',
          '-reconnect_streamed',
          '1',
          '-reconnect_delay_max',
          '5',
          '-i',
          finalUrl,
          '-t',
          '600',
          '-c',
          'copy',
          '-movflags',
          '+faststart',
          destPath,
        ],
        { timeout: 120_000 },
      );

      const stats = fs.statSync(destPath);
      if (stats.size < 512) {
        throw new Error('EMPTY_STREAM_OUTPUT');
      }
      const baseName = path.basename(finalPathname) || `remote_${params.videoId}.mp4`;
      return {
        filePath: destPath,
        fileName: sanitizeFileName(baseName.replace(/\.(m3u8|mpd)$/i, '.mp4'), '.mp4'),
        title: baseName.replace(/\.[^.]+$/, ''),
        mimeType: 'video/mp4',
        extension: '.mp4',
        fileSizeBytes: stats.size,
        platformLabel,
      };
    } catch {
      if (fs.existsSync(destPath)) {
        try {
          fs.unlinkSync(destPath);
        } catch {
          // Ignore cleanup
        }
      }
      try {
        return await resolveWithYtDlp(
          finalUrl,
          params.uploadsDir,
          params.rootDir,
          params.videoId,
          params.cookiesText,
        );
      } catch {
        throw new Error('ไม่สามารถดาวน์โหลดสตรีม HLS/DASH จาก URL นี้ได้ กรุณาตรวจสอบว่าลิงก์เปิดให้เข้าถึงได้โดยไม่ต้องใช้โทเค็นเฉพาะเครื่อง');
      }
    }
  }

  // Webpage returned text/html -> try OG <video> tags and yt-dlp automatically
  if (contentType.includes('text/html')) {
    const html = await probeResp.text();
    const destMp4 = path.join(params.uploadsDir, `${params.videoId}_web.mp4`);

    const ogCandidates = extractHtmlOgVideoUrls(html, finalUrl);
    for (const candidate of ogCandidates) {
      try {
        const dl = await streamDirectMediaToFile(candidate, destMp4);
        const pageTitle = extractHtmlTitle(html);
        return {
          filePath: destMp4,
          fileName: sanitizeFileName(dl.fileName || pageTitle || `web_${params.videoId}.mp4`),
          title: pageTitle || undefined,
          mimeType: dl.contentType,
          extension: '.mp4',
          fileSizeBytes: dl.fileSizeBytes,
          platformLabel,
        };
      } catch {
        if (fs.existsSync(destMp4)) {
          try {
            fs.unlinkSync(destMp4);
          } catch {
            // Ignore cleanup
          }
        }
      }
    }

    try {
      return await resolveWithYtDlp(
        targetUrl,
        params.uploadsDir,
        params.rootDir,
        params.videoId,
        params.cookiesText,
      );
    } catch {
      throw new Error(
        'ไม่พบสตรีมวิดีโอที่ดาวน์โหลดได้ในหน้าเว็บนี้ ระบบรองรับเฉพาะลิงก์ที่มีวิดีโอที่เปิดแชร์สาธารณะเท่านั้น',
      );
    }
  }

  await probeResp.body?.cancel();
  throw new Error(`URL ปลายทางส่งชนิดข้อมูล "${contentType || 'ไม่ระบุ'}" ซึ่งไม่ใช่วิดีโอหรือสตรีมวิดีโอ`);
}
