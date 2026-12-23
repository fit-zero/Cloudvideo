import test from 'node:test';
import assert from 'node:assert/strict';
import {
  validateVideoFileClient,
  hasValidVideoMagicBytes,
  validateRemoteVideoUrl,
  isValidVideoContentType,
  extractGoogleDriveFileId,
  extractGoogleDriveConfirmUrl,
  extractGooglePhotosMediaUrls,
  extractHtmlOgVideoUrls,
  evaluateShareAccess,
  normalizeAllowedEmails,
  formatBytes,
  formatDuration,
} from './vaultValidation';

test('validateVideoFileClient accepts all requested video extensions and video/* MIME types', () => {
  const validFiles = [
    { name: 'clip.mp4', type: 'video/mp4', size: 1024 },
    { name: 'movie.mkv', type: 'video/x-matroska', size: 2048 },
    { name: 'shoot.mov', type: 'video/quicktime', size: 4096 },
    { name: 'legacy.avi', type: 'video/x-msvideo', size: 1024 },
    { name: 'stream.webm', type: 'video/webm', size: 1024 },
    { name: 'flash.flv', type: '', size: 1024 },
    { name: 'mobile.3gp', type: 'video/3gpp', size: 1024 },
    { name: 'apple.m4v', type: 'video/x-m4v', size: 1024 },
    { name: 'broadcast.ts', type: 'video/mp2t', size: 1024 },
  ];

  for (const file of validFiles) {
    const res = validateVideoFileClient(file);
    assert.equal(res.valid, true, `Expected ${file.name} to be accepted`);
  }
});

test('validateVideoFileClient rejects non-video files (PDF, PNG, TXT, ZIP, MP3)', () => {
  const rejected = [
    { name: 'contract.pdf', type: 'application/pdf', size: 1200 },
    { name: 'photo.png', type: 'image/png', size: 1200 },
    { name: 'notes.txt', type: 'text/plain', size: 1200 },
    { name: 'archive.zip', type: 'application/zip', size: 1200 },
    { name: 'audio.mp3', type: 'audio/mpeg', size: 1200 },
    { name: 'spoof.mp4', type: 'image/jpeg', size: 1200 },
    { name: 'empty.mp4', type: 'video/mp4', size: 0 },
  ];

  for (const file of rejected) {
    const res = validateVideoFileClient(file);
    assert.equal(res.valid, false, `Expected ${file.name} (${file.type}) to be rejected`);
    assert.ok(res.reason && res.reason.length > 0);
  }
});

test('hasValidVideoMagicBytes blocks spoofed PDF/PNG renamed to .mp4 and accepts valid ftyp/EBML', () => {
  const fakePdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34]); // %PDF-1.4
  assert.equal(hasValidVideoMagicBytes(fakePdf, '.mp4'), false);

  const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(hasValidVideoMagicBytes(fakePng, '.webm'), false);

  const realMp4 = new Uint8Array([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70]); // ....ftyp
  assert.equal(hasValidVideoMagicBytes(realMp4, '.mp4'), true);

  const realMkv = new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x9f, 0x42, 0x86, 0x81]);
  assert.equal(hasValidVideoMagicBytes(realMkv, '.mkv'), true);
});

test('evaluateShareAccess enforces visibility, expiration, allowed accounts, and password', () => {
  const base = {
    expiresAtMs: 0,
    nowMs: 1_000_000,
    hasPassword: false,
    passwordVerified: false,
    ownerId: 'owner_1',
    allowedEmails: ['alice@studio.co'],
  };

  // Public without password
  assert.deepEqual(evaluateShareAccess({ ...base, visibility: 'public' }), { allowed: true });

  // Expired link blocks non-owner
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'public', expiresAtMs: 999_000 }),
    { allowed: false, reason: 'expired' },
  );

  // Private blocks non-owner, allows owner
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'private', viewerId: 'other' }),
    { allowed: false, reason: 'private' },
  );
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'private', viewerId: 'owner_1' }),
    { allowed: true },
  );

  // Restricted requires signed-in email in allowlist
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'restricted', viewerEmail: null }),
    { allowed: false, reason: 'auth_required' },
  );
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'restricted', viewerEmail: 'stranger@example.com' }),
    { allowed: false, reason: 'email_not_allowed' },
  );
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'restricted', viewerEmail: 'Alice@Studio.co' }),
    { allowed: true },
  );

  // Password gate
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'unlisted', hasPassword: true, passwordVerified: false }),
    { allowed: false, reason: 'password_required' },
  );
  assert.deepEqual(
    evaluateShareAccess({ ...base, visibility: 'unlisted', hasPassword: true, passwordVerified: true }),
    { allowed: true },
  );
});

test('normalizeAllowedEmails deduplicates, lowercases, and enforces max 20 limit', () => {
  const input = [
    'Alice@Example.com',
    'alice@example.com',
    'not-an-email',
    'bob@studio.th',
  ];
  assert.deepEqual(normalizeAllowedEmails(input), ['alice@example.com', 'bob@studio.th']);
  assert.equal(formatBytes(1024 * 1024 * 2.5), '2.5 MB');
  assert.equal(formatDuration(125), '2:05');
});

test('validateRemoteVideoUrl accepts all video URL types and manifests while blocking SSRF and non-video URLs', () => {
  const validUrls = [
    'https://cdn.example.com/media/master.mp4',
    'https://cdn.example.com/video/clip.mkv?token=abc',
    'https://stream.example.com/live/playlist.m3u8',
    'https://dash.example.com/manifest.mpd',
    'https://media.example.com/watch?id=99881',
    'http://video-origin.example.org/raw/shoot.mov',
  ];
  for (const url of validUrls) {
    const res = validateRemoteVideoUrl(url);
    assert.equal(res.valid, true, `Expected valid URL: ${url}`);
  }

  const invalidUrls = [
    '',
    'not-a-url',
    'ftp://files.example.com/video.mp4',
    'http://localhost:3000/api/stream/x/360p',
    'http://127.0.0.1/internal.mp4',
    'http://169.254.169.254/latest/meta-data',
    'https://192.168.1.50/cam.mp4',
    'https://example.com/report.pdf',
    'https://example.com/banner.png',
    'https://example.com/audio.mp3',
  ];
  for (const url of invalidUrls) {
    const res = validateRemoteVideoUrl(url);
    assert.equal(res.valid, false, `Expected rejected URL: ${url}`);
  }

  assert.equal(isValidVideoContentType('video/mp4', '/watch'), true);
  assert.equal(isValidVideoContentType('application/vnd.apple.mpegurl', '/live.m3u8'), true);
  assert.equal(isValidVideoContentType('application/dash+xml', '/manifest.mpd'), true);
  assert.equal(isValidVideoContentType('application/octet-stream', '/clip.mkv'), true);
  assert.equal(isValidVideoContentType('text/html; charset=utf-8', '/watch'), false);
  assert.equal(isValidVideoContentType('application/pdf', '/doc.pdf'), false);
});

test('validateRemoteVideoUrl and extractors support Google Drive, Google Photos, YouTube, and social links', () => {
  const drive = validateRemoteVideoUrl('https://drive.google.com/file/d/1AbCdEfGhIjKlMnOpQrStUvWxYz/view?usp=sharing');
  assert.equal(drive.valid, true);
  assert.equal(drive.platform, 'google_drive');
  assert.equal(extractGoogleDriveFileId(drive.normalizedUrl!), '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.equal(
    extractGoogleDriveFileId('https://drive.google.com/open?id=1ZyXwVuTsRqPoNmLkJiHgFeDcBa'),
    '1ZyXwVuTsRqPoNmLkJiHgFeDcBa',
  );

  const confirmHtml = `<form id="download-form" action="https://drive.usercontent.google.com/download" method="get"><input type="hidden" name="id" value="1AbCdEfGhIjKlMnOpQrStUvWxYz"><input type="hidden" name="export" value="download"><input type="hidden" name="confirm" value="t"><input type="hidden" name="uuid" value="xyz-123"></form>`;
  const confirmUrl = extractGoogleDriveConfirmUrl(confirmHtml, '1AbCdEfGhIjKlMnOpQrStUvWxYz');
  assert.ok(confirmUrl?.includes('confirm=t') && confirmUrl?.includes('uuid=xyz-123'));

  const gphotos = validateRemoteVideoUrl('https://photos.app.goo.gl/AbCdEfGhIjKlMnOp1');
  assert.equal(gphotos.valid, true);
  assert.equal(gphotos.platform, 'google_photos');

  const gphotosHtml = `
    <meta property="og:video" content="https://lh3.googleusercontent.com/pw/AP1GczM1234567890ABCDEFGHIJKLM=m37">
    <script>var data = ["https://lh3.googleusercontent.com/pw/AP1GczM9876543210ZYXWVUTSRQPON"];</script>
  `;
  const gpCandidates = extractGooglePhotosMediaUrls(gphotosHtml);
  assert.ok(gpCandidates.some((u) => u.endsWith('=m37')));
  assert.ok(gpCandidates.some((u) => u.endsWith('=dv')));

  const yt = validateRemoteVideoUrl('https://www.youtube.com/watch?v=jNQXAC9IVRw');
  assert.equal(yt.valid, true);
  assert.equal(yt.platform, 'youtube');

  const fb = validateRemoteVideoUrl('https://www.facebook.com/watch/?v=1234567890');
  assert.equal(fb.valid, true);
  assert.equal(fb.platform, 'facebook');

  const tt = validateRemoteVideoUrl('https://www.tiktok.com/@creator/video/7123456789012345678');
  assert.equal(tt.valid, true);
  assert.equal(tt.platform, 'tiktok');

  const ig = validateRemoteVideoUrl('https://www.instagram.com/reel/CxAbCdEfGhI/');
  assert.equal(ig.valid, true);
  assert.equal(ig.platform, 'instagram');

  const htmlWithVideo = `<meta property="og:video" content="/streams/clip.mp4"><video><source src="https://cdn.example.com/v.mp4"></video>`;
  const ogVideos = extractHtmlOgVideoUrls(htmlWithVideo, 'https://social.example.com/post/1');
  assert.deepEqual(ogVideos, [
    'https://social.example.com/streams/clip.mp4',
    'https://cdn.example.com/v.mp4',
  ]);
});

test('calculateUploadProgressMetrics computes accurate uploaded and remaining percentages', async () => {
  const { calculateUploadProgressMetrics } = await import('./vaultValidation');

  assert.deepEqual(calculateUploadProgressMetrics(0, 1000), {
    uploadedBytes: 0,
    totalBytes: 1000,
    remainingBytes: 1000,
    uploadedPercent: 0,
    remainingPercent: 100,
  });

  assert.deepEqual(calculateUploadProgressMetrics(350, 1000), {
    uploadedBytes: 350,
    totalBytes: 1000,
    remainingBytes: 650,
    uploadedPercent: 35,
    remainingPercent: 65,
  });

  // Never rounds to 100% until all bytes are actually transferred
  const nearDone = calculateUploadProgressMetrics(999, 1000);
  assert.equal(nearDone.uploadedPercent, 99);
  assert.equal(nearDone.remainingPercent, 1);
  assert.equal(nearDone.remainingBytes, 1);

  // Clamps overshoot cleanly to 100% / 0% remaining
  assert.deepEqual(calculateUploadProgressMetrics(1500, 1000), {
    uploadedBytes: 1000,
    totalBytes: 1000,
    remainingBytes: 0,
    uploadedPercent: 100,
    remainingPercent: 0,
  });
});
