import { useEffect, useRef, useState } from 'react';
import { AlertCircle, CheckCircle2, Film, Globe, Upload, X } from 'lucide-react';
import {
  ALLOWED_VIDEO_EXTENSIONS,
  calculateUploadProgressMetrics,
  formatBytes,
  validateRemoteVideoUrl,
  validateVideoFileClient,
  type ShareVisibility,
} from '../lib/vaultValidation';
import type { SharePolicyRecord, VideoRecord } from '../types/vault';

interface UploadModalProps {
  isOpen: boolean;
  ownerId: string;
  defaultVisibility: ShareVisibility;
  onClose: () => void;
  onUploaded: (video: VideoRecord, share: SharePolicyRecord) => void;
}

type UploadMode = 'file' | 'url';

interface UploadProgressState {
  uploadedPercent: number;
  remainingPercent: number;
  uploadedBytes: number;
  totalBytes: number;
  remainingBytes: number;
  phaseLabel: string;
  subLabel?: string;
}

const CHUNKED_THRESHOLD_BYTES = 4 * 1024 * 1024; // Files > 4 MB upload in 8 MB chunks to bypass 32 MB proxy limit

async function parseJsonSafe<T extends { error?: string }>(response: Response): Promise<T> {
  const rawText = await response.text();
  try {
    return JSON.parse(rawText) as T;
  } catch {
    if (response.status === 413) {
      return {
        error: 'ขนาดคำขอเกินขีดจำกัดของพร็อกซี ระบบกำลังสลับใช้อัปโหลดแบบแบ่งส่วนอัตโนมัติ กรุณาลองใหม่อีกครั้ง',
      } as T;
    }
    return {
      error: `เซิร์ฟเวอร์ตอบกลับไม่สมบูรณ์ (HTTP ${response.status}) กรุณาลองใหม่อีกครั้ง`,
    } as T;
  }
}

function parseJsonStringSafe<T extends { error?: string }>(rawText: string, status: number): T {
  try {
    return JSON.parse(rawText) as T;
  } catch {
    if (status === 413) {
      return {
        error: 'ขนาดคำขอเกินขีดจำกัดของพร็อกซี ระบบกำลังสลับใช้อัปโหลดแบบแบ่งส่วนอัตโนมัติ กรุณาลองใหม่อีกครั้ง',
      } as T;
    }
    return {
      error: `เซิร์ฟเวอร์ตอบกลับไม่สมบูรณ์ (HTTP ${status}) กรุณาลองใหม่อีกครั้ง`,
    } as T;
  }
}

function xhrSendWithProgress<T extends { error?: string }>(params: {
  url: string;
  body: Document | XMLHttpRequestBodyInit;
  headers?: Record<string, string>;
  onUploadProgress: (loadedBytes: number, totalBytes: number) => void;
}): Promise<{ ok: boolean; status: number; data: T }> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', params.url, true);
    if (params.headers) {
      for (const [k, v] of Object.entries(params.headers)) {
        xhr.setRequestHeader(k, v);
      }
    }
    xhr.upload.onprogress = (evt) => {
      if (evt.lengthComputable) {
        params.onUploadProgress(evt.loaded, evt.total);
      }
    };
    xhr.onload = () => {
      const ok = xhr.status >= 200 && xhr.status < 300;
      const data = parseJsonStringSafe<T>(xhr.responseText || '', xhr.status);
      resolve({ ok, status: xhr.status, data });
    };
    xhr.onerror = () => reject(new Error('ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์อัปโหลดได้'));
    xhr.onabort = () => reject(new Error('การอัปโหลดถูกยกเลิก'));
    xhr.send(params.body);
  });
}

export function UploadModal({
  isOpen,
  ownerId,
  defaultVisibility,
  onClose,
  onUploaded,
}: UploadModalProps) {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const urlProgressTimerRef = useRef<number | null>(null);
  const [mode, setMode] = useState<UploadMode>('file');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [remoteUrl, setRemoteUrl] = useState('');
  const [cookiesText, setCookiesText] = useState('');
  const [showAdvancedUrl, setShowAdvancedUrl] = useState(false);
  const [title, setTitle] = useState('');
  const [visibility, setVisibility] = useState<ShareVisibility>(defaultVisibility);
  const [validationError, setValidationError] = useState<string | null>(null);
  const [validationMeta, setValidationMeta] = useState<string | null>(null);
  const [uploadProgress, setUploadProgress] = useState<UploadProgressState | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    return () => {
      if (urlProgressTimerRef.current !== null) {
        window.clearInterval(urlProgressTimerRef.current);
      }
    };
  }, []);

  if (!isOpen) return null;

  const stopUrlProgressAnimation = () => {
    if (urlProgressTimerRef.current !== null) {
      window.clearInterval(urlProgressTimerRef.current);
      urlProgressTimerRef.current = null;
    }
  };

  const handleCandidateFile = (file: File | null) => {
    setValidationError(null);
    setValidationMeta(null);
    if (!file) {
      setSelectedFile(null);
      return;
    }

    const result = validateVideoFileClient({
      name: file.name,
      type: file.type,
      size: file.size,
    });

    if (!result.valid) {
      setSelectedFile(null);
      setValidationError(result.reason || 'ระบบรองรับเฉพาะไฟล์วิดีโอเท่านั้น');
      return;
    }

    setSelectedFile(file);
    setValidationMeta(`${result.normalizedMime} · ${result.extension} · ${formatBytes(file.size)}`);
    if (!title.trim()) {
      setTitle(file.name.replace(/\.[^.]+$/, ''));
    }
  };

  const handleRemoteUrlChange = (val: string) => {
    setRemoteUrl(val);
    setValidationError(null);
    setValidationMeta(null);
    if (!val.trim()) return;
    const check = validateRemoteVideoUrl(val);
    if (!check.valid) {
      setValidationError(check.reason || 'URL วิดีโอไม่ถูกต้อง');
    } else if (check.platform === 'google_photos') {
      setValidationMeta('ตรวจพบลิงก์ Google รูปภาพ (Google Photos) · พร้อมดึงวิดีโอเข้าเซิร์ฟเวอร์');
    } else if (check.platform === 'google_drive') {
      setValidationMeta('ตรวจพบลิงก์ Google Drive · พร้อมดึงไฟล์วิดีโอเข้าเซิร์ฟเวอร์');
    } else if (check.platform === 'youtube') {
      setValidationMeta('ตรวจพบลิงก์ YouTube · พร้อมแยกสตรีมวิดีโอเข้าเซิร์ฟเวอร์');
    } else if (
      check.platform === 'facebook' ||
      check.platform === 'tiktok' ||
      check.platform === 'instagram' ||
      check.platform === 'twitter' ||
      check.platform === 'vimeo' ||
      check.platform === 'social'
    ) {
      setValidationMeta(`ตรวจพบลิงก์ ${check.platformLabel} · พร้อมแยกวิดีโอและแปลง 4 ระดับ`);
    } else {
      setValidationMeta(
        check.isStreamManifest
          ? `ตรวจพบลิงก์สตรีม (${check.detectedExtension}) พร้อมแปลง 4 ระดับ`
          : `ตรวจพบลิงก์วิดีโอระยะไกล (${check.platformLabel || check.detectedExtension || 'video/*'})`,
      );
    }
  };

  const uploadFileInChunks = async (file: File, cleanTitle: string) => {
    const initialMetrics = calculateUploadProgressMetrics(0, file.size);
    setUploadProgress({
      ...initialMetrics,
      phaseLabel: 'กำลังเตรียมเซสชันอัปโหลดแบบแบ่งส่วน...',
    });

    const initRes = await fetch('/api/videos/upload/init', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        fileName: file.name,
        mimeType: file.type,
        fileSize: file.size,
        ownerId,
        title: cleanTitle,
        visibility,
      }),
    });
    const initPayload = await parseJsonSafe<{
      uploadId?: string;
      chunkSizeBytes?: number;
      error?: string;
    }>(initRes);

    if (!initRes.ok || !initPayload.uploadId) {
      throw new Error(initPayload.error || 'ไม่สามารถเริ่มต้นการอัปโหลดแบบแบ่งส่วนได้');
    }

    const uploadId = initPayload.uploadId;
    const chunkSize = initPayload.chunkSizeBytes || 8 * 1024 * 1024;
    const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

    for (let idx = 0; idx < totalChunks; idx += 1) {
      const start = idx * chunkSize;
      const end = Math.min(file.size, start + chunkSize);
      const slice = file.slice(start, end);

      const chunkResult = await xhrSendWithProgress<{ error?: string }>({
        url: `/api/videos/upload/chunk/${encodeURIComponent(uploadId)}`,
        body: slice,
        headers: {
          'Content-Type': 'application/octet-stream',
          'x-chunk-index': String(idx),
        },
        onUploadProgress: (loadedBytes) => {
          const totalUploaded = Math.min(file.size, start + Math.min(slice.size, loadedBytes));
          const metrics = calculateUploadProgressMetrics(totalUploaded, file.size);
          setUploadProgress({
            ...metrics,
            phaseLabel: 'กำลังอัปโหลดไฟล์วิดีโอ...',
            subLabel: `ส่วนที่ ${idx + 1}/${totalChunks}`,
          });
        },
      });

      if (!chunkResult.ok) {
        throw new Error(chunkResult.data.error || `ส่งส่วนที่ ${idx + 1}/${totalChunks} ไม่สำเร็จ`);
      }

      const doneMetrics = calculateUploadProgressMetrics(end, file.size);
      setUploadProgress({
        ...doneMetrics,
        phaseLabel:
          end >= file.size
            ? 'กำลังตรวจสอบส่วนหัวไฟล์และส่งเข้าคิว 4 ระดับ...'
            : 'กำลังอัปโหลดไฟล์วิดีโอ...',
        subLabel: `ส่วนที่ ${idx + 1}/${totalChunks}`,
      });
    }

    const completeRes = await fetch(`/api/videos/upload/complete/${encodeURIComponent(uploadId)}`, {
      method: 'POST',
    });
    const completePayload = await parseJsonSafe<{
      video?: VideoRecord;
      share?: SharePolicyRecord;
      error?: string;
    }>(completeRes);

    if (!completeRes.ok || !completePayload.video || !completePayload.share) {
      throw new Error(completePayload.error || 'ยืนยันไฟล์ที่อัปโหลดไม่สำเร็จ');
    }

    setUploadProgress({
      ...calculateUploadProgressMetrics(file.size, file.size),
      phaseLabel: 'อัปโหลดเสร็จสมบูรณ์ กำลังเปิดคิวแปลงไฟล์ 4 ระดับ',
    });

    return { video: completePayload.video, share: completePayload.share };
  };

  const handleSubmitUpload = async (e: React.FormEvent) => {
    e.preventDefault();
    setValidationError(null);
    setUploadProgress(null);

    if (mode === 'url') {
      const check = validateRemoteVideoUrl(remoteUrl);
      if (!check.valid) {
        setValidationError(check.reason || 'กรุณากรอก URL วิดีโอที่ถูกต้อง');
        return;
      }

      setSubmitting(true);
      let simulatedPct = 10;
      const platformText = check.platformLabel || 'URL ระยะไกล';
      setUploadProgress({
        uploadedBytes: 0,
        totalBytes: 0,
        remainingBytes: 0,
        uploadedPercent: simulatedPct,
        remainingPercent: 100 - simulatedPct,
        phaseLabel: `กำลังเชื่อมต่อและดึงวิดีโอจาก ${platformText}...`,
      });

      stopUrlProgressAnimation();
      urlProgressTimerRef.current = window.setInterval(() => {
        simulatedPct = simulatedPct < 60 ? simulatedPct + 6 : simulatedPct < 90 ? simulatedPct + 2 : 90;
        setUploadProgress({
          uploadedBytes: 0,
          totalBytes: 0,
          remainingBytes: 0,
          uploadedPercent: simulatedPct,
          remainingPercent: 100 - simulatedPct,
          phaseLabel:
            simulatedPct < 45
              ? `กำลังเชื่อมต่อ ${platformText}...`
              : simulatedPct < 78
                ? 'กำลังดาวน์โหลดและตรวจสอบไบต์วิดีโอเข้าเซิร์ฟเวอร์...'
                : 'กำลังนำเข้าคิวแปลงไฟล์ 4 ระดับ...',
        });
      }, 450);

      try {
        const response = await fetch('/api/videos/remote-url', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            url: check.normalizedUrl,
            ownerId,
            title: title.trim() || undefined,
            visibility,
            cookiesText: cookiesText.trim() || undefined,
          }),
        });
        stopUrlProgressAnimation();
        const payload = await parseJsonSafe<{
          video?: VideoRecord;
          share?: SharePolicyRecord;
          error?: string;
        }>(response);
        if (!response.ok || !payload.video || !payload.share) {
          setValidationMeta(null);
          setValidationError(payload.error || 'นำเข้าจาก URL ระยะไกลไม่สำเร็จ');
          setUploadProgress(null);
          setSubmitting(false);
          return;
        }
        setUploadProgress({
          uploadedBytes: payload.video.originalSizeBytes,
          totalBytes: payload.video.originalSizeBytes,
          remainingBytes: 0,
          uploadedPercent: 100,
          remainingPercent: 0,
          phaseLabel: 'นำเข้าวิดีโอจาก URL สำเร็จแล้ว',
        });
        onUploaded(payload.video, payload.share);
        setRemoteUrl('');
        setCookiesText('');
        setTitle('');
        setValidationMeta(null);
        setUploadProgress(null);
        setSubmitting(false);
        onClose();
      } catch (err) {
        stopUrlProgressAnimation();
        setValidationMeta(null);
        setValidationError(
          err instanceof Error ? err.message : `ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์นำเข้า URL ได้: ${String(err)}`,
        );
        setUploadProgress(null);
        setSubmitting(false);
      }
      return;
    }

    if (!selectedFile) {
      setValidationMeta(null);
      setValidationError('กรุณาเลือกไฟล์วิดีโอที่ผ่านการตรวจสอบก่อนอัปโหลด');
      return;
    }

    setSubmitting(true);
    const cleanTitle = title.trim() || selectedFile.name.replace(/\.[^.]+$/, '');
    try {
      if (selectedFile.size > CHUNKED_THRESHOLD_BYTES) {
        const result = await uploadFileInChunks(selectedFile, cleanTitle);
        onUploaded(result.video, result.share);
      } else {
        const formData = new FormData();
        formData.append('video', selectedFile);
        formData.append('ownerId', ownerId);
        formData.append('title', cleanTitle);
        formData.append('visibility', visibility);

        setUploadProgress({
          ...calculateUploadProgressMetrics(0, selectedFile.size),
          phaseLabel: 'กำลังอัปโหลดไฟล์วิดีโอ...',
        });

        const result = await xhrSendWithProgress<{
          video?: VideoRecord;
          share?: SharePolicyRecord;
          error?: string;
        }>({
          url: '/api/videos/upload',
          body: formData,
          onUploadProgress: (loadedBytes, totalBytes) => {
            const targetTotal = totalBytes > 0 ? totalBytes : selectedFile.size;
            const cappedLoaded = Math.min(targetTotal - 1, loadedBytes);
            const metrics = calculateUploadProgressMetrics(Math.max(0, cappedLoaded), targetTotal);
            setUploadProgress({
              ...metrics,
              phaseLabel:
                metrics.uploadedPercent >= 95
                  ? 'กำลังตรวจสอบส่วนหัวไฟล์วิดีโอ...'
                  : 'กำลังอัปโหลดไฟล์วิดีโอ...',
            });
          },
        });

        if (!result.ok || !result.data.video || !result.data.share) {
          setValidationMeta(null);
          setValidationError(result.data.error || 'อัปโหลดวิดีโอไม่สำเร็จ');
          setUploadProgress(null);
          setSubmitting(false);
          return;
        }
        setUploadProgress({
          ...calculateUploadProgressMetrics(selectedFile.size, selectedFile.size),
          phaseLabel: 'อัปโหลดเสร็จสมบูรณ์ กำลังเปิดคิวแปลงไฟล์ 4 ระดับ',
        });
        onUploaded(result.data.video, result.data.share);
      }

      setSelectedFile(null);
      setTitle('');
      setValidationMeta(null);
      setUploadProgress(null);
      setSubmitting(false);
      onClose();
    } catch (err) {
      setValidationMeta(null);
      setValidationError(
        err instanceof Error ? err.message : `ไม่สามารถเชื่อมต่อเซิร์ฟเวอร์อัปโหลดได้: ${String(err)}`,
      );
      setUploadProgress(null);
      setSubmitting(false);
    }
  };

  const handleSampleIngest = async () => {
    setSubmitting(true);
    setValidationError(null);
    setUploadProgress(null);
    try {
      const endpoint = mode === 'url' ? '/api/videos/remote-url' : '/api/videos/demo-ingest';
      const body =
        mode === 'url'
          ? {
              useSampleFeed: true,
              url: remoteUrl.trim() || 'https://cdn.klangvault.demo/streams/bangkok-master.m3u8',
              ownerId,
              title: title.trim() || 'วิดีโอนำเข้าจาก URL ระยะไกล (CDN Stream)',
              visibility,
            }
          : {
              ownerId,
              title: title.trim() || 'วิดีโอทดสอบคิวแปลงไฟล์ 4 ระดับ (360p-1080p)',
              preset: 'mountain',
              visibility,
            };

      const response = await fetch(endpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      const payload = await parseJsonSafe<{
        video?: VideoRecord;
        share?: SharePolicyRecord;
        error?: string;
      }>(response);
      if (!response.ok || !payload.video || !payload.share) {
        setValidationError(payload.error || 'ไม่สามารถสร้างงานทดสอบได้');
        setSubmitting(false);
        return;
      }
      onUploaded(payload.video, payload.share);
      setSubmitting(false);
      onClose();
    } catch (err) {
      setValidationError(`เกิดข้อผิดพลาด: ${err instanceof Error ? err.message : String(err)}`);
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="upload-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-xl w-full p-4 sm:p-6 space-y-4 sm:space-y-5 shadow-lg max-h-[92vh] overflow-y-auto my-auto">
        <div className="flex items-start justify-between gap-4">
          <div>
            <h2 id="upload-modal-title" className="text-lg font-semibold text-slate-900">
              นำเข้าไฟล์วิดีโอสู่คลัง (Video-Only Vault)
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              รองรับทั้งการอัปโหลดจากเครื่อง (แบ่งส่วนอัตโนมัติ) และลิงก์ Google รูปภาพ, Google Drive, YouTube, โซเชียล และสตรีม
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่างอัปโหลดวิดีโอ"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Mode Switcher Tabs */}
        <div
          className="flex items-center gap-1 p-1 bg-slate-100 rounded-lg w-fit"
          role="tablist"
          aria-label="วิธีนำเข้าวิดีโอ"
        >
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'file'}
            onClick={() => {
              setMode('file');
              setValidationError(null);
              setValidationMeta(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'file' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            อัปโหลดไฟล์จากเครื่อง
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'url'}
            onClick={() => {
              setMode('url');
              setValidationError(null);
              setValidationMeta(null);
            }}
            className={`px-3.5 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              mode === 'url' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            นำเข้าจาก URL ระยะไกล
          </button>
        </div>

        <form onSubmit={handleSubmitUpload} className="space-y-4">
          {mode === 'file' ? (
            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={(e) => {
                e.preventDefault();
                setIsDragging(false);
                handleCandidateFile(e.dataTransfer.files?.[0] || null);
              }}
              className={`border-2 border-dashed rounded-xl p-6 text-center transition-colors ${
                isDragging
                  ? 'border-blue-600 bg-blue-50/50'
                  : 'border-slate-300 bg-slate-50 hover:border-slate-400'
              }`}
            >
              <input
                ref={fileInputRef}
                id="video-file-input"
                type="file"
                accept="video/*,.mp4,.mkv,.mov,.avi,.webm,.flv,.3gp,.m4v,.ts,.mts,.m2ts,.wmv,.ogv"
                onChange={(e) => handleCandidateFile(e.target.files?.[0] || null)}
                className="sr-only"
              />
              <Film className="w-8 h-8 text-slate-500 mx-auto mb-2" />
              <p className="text-sm font-medium text-slate-900">
                ลากไฟล์วิดีโอมาวางที่นี่ หรือเลือกจากเครื่อง
              </p>
              <p className="text-xs text-slate-500 mt-1">
                รองรับเฉพาะ {ALLOWED_VIDEO_EXTENSIONS.slice(0, 9).join(', ')} และสกุลวิดีโอทุกประเภท
              </p>
              <div className="mt-4">
                <button
                  type="button"
                  onClick={() => fileInputRef.current?.click()}
                  className="px-4 py-2 text-sm font-medium text-slate-800 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
                >
                  เลือกไฟล์วิดีโอ
                </button>
              </div>
            </div>
          ) : (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-xl space-y-2.5">
              <label htmlFor="remote-video-url-input" className="block text-sm font-medium text-slate-900">
                ลิงก์วิดีโอ (Google รูปภาพ / Google Drive / YouTube / โซเชียล / .mp4 / .m3u8)
              </label>
              <div className="relative">
                <Globe className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                <input
                  id="remote-video-url-input"
                  type="url"
                  value={remoteUrl}
                  onChange={(e) => handleRemoteUrlChange(e.target.value)}
                  placeholder="https://photos.app.goo.gl/... หรือ drive.google.com / youtube.com / tiktok / .mp4"
                  className="w-full pl-9 pr-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
              </div>
              <p className="text-xs text-slate-500">
                รองรับลิงก์แชร์ Google รูปภาพ, Google Drive, YouTube, Facebook, TikTok, Instagram, X, Vimeo และลิงก์วิดีโอ/สตรีมตรง
              </p>

              <div className="pt-1">
                <button
                  type="button"
                  onClick={() => setShowAdvancedUrl((v) => !v)}
                  className="text-xs font-medium text-blue-700 hover:underline"
                >
                  {showAdvancedUrl
                    ? 'ซ่อนตัวเลือก Cookies เสริม'
                    : '+ แนบ Cookies เสริม (กรณี YouTube หรือโพสต์โซเชียลที่ต้องยืนยันตัวตน)'}
                </button>
                {showAdvancedUrl && (
                  <div className="mt-2 space-y-1">
                    <label htmlFor="remote-cookies-input" className="block text-xs text-slate-600">
                      Netscape cookies.txt (ใช้ชั่วคราวเฉพาะคำขอนี้และลบทันทีหลังดึงไฟล์)
                    </label>
                    <textarea
                      id="remote-cookies-input"
                      rows={3}
                      value={cookiesText}
                      onChange={(e) => setCookiesText(e.target.value)}
                      placeholder="# Netscape HTTP Cookie File..."
                      className="w-full px-3 py-2 text-xs font-mono bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    />
                  </div>
                )}
              </div>
            </div>
          )}

          {validationError && (
            <div
              role="alert"
              className="flex items-start gap-2.5 p-3.5 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm"
            >
              <AlertCircle className="w-4 h-4 shrink-0 mt-0.5 text-red-600" />
              <span className="min-w-0 break-words">{validationError}</span>
            </div>
          )}

          {validationMeta && (
            <div className="flex items-start gap-2.5 p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-900 text-sm">
              <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5 text-emerald-600" />
              <div className="min-w-0">
                {selectedFile && mode === 'file' && (
                  <p className="font-medium truncate">{selectedFile.name}</p>
                )}
                <p className="text-xs text-emerald-800 font-mono tabular-nums mt-0.5">
                  {validationMeta}
                </p>
              </div>
            </div>
          )}

          {uploadProgress && (
            <div
              data-testid="upload-progress-panel"
              className="p-4 rounded-xl bg-blue-50/90 border border-blue-200 space-y-2.5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 min-w-0">
                  <span
                    className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                      uploadProgress.uploadedPercent >= 100
                        ? 'bg-emerald-500'
                        : 'bg-blue-600 animate-ping'
                    }`}
                  />
                  <span className="text-xs font-semibold text-slate-900 truncate">
                    {uploadProgress.phaseLabel}
                  </span>
                </div>

                <div className="flex items-center gap-2.5 text-xs font-mono tabular-nums shrink-0">
                  <span className="font-semibold text-blue-700">
                    อัปโหลดแล้ว {uploadProgress.uploadedPercent}%
                  </span>
                  <span className="text-slate-300" aria-hidden="true">
                    ·
                  </span>
                  <span className="font-medium text-slate-600">
                    เหลืออีก {uploadProgress.remainingPercent}%
                  </span>
                </div>
              </div>

              <div
                role="progressbar"
                aria-label="ความคืบหน้าการอัปโหลดไฟล์วิดีโอ"
                aria-valuenow={uploadProgress.uploadedPercent}
                aria-valuemin={0}
                aria-valuemax={100}
                className="w-full h-3 bg-blue-100 rounded-full overflow-hidden border border-blue-200/70"
              >
                <div
                  className={`h-full rounded-full transition-[width] duration-200 ease-out ${
                    uploadProgress.uploadedPercent >= 100
                      ? 'bg-emerald-500'
                      : 'bg-gradient-to-r from-blue-600 via-sky-500 to-blue-600 upload-progress-stripes'
                  }`}
                  style={{ width: `${uploadProgress.uploadedPercent}%` }}
                />
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] font-mono tabular-nums text-slate-600">
                <span>
                  {uploadProgress.totalBytes > 0
                    ? `ส่งแล้ว ${formatBytes(uploadProgress.uploadedBytes)} / ${formatBytes(uploadProgress.totalBytes)}`
                    : 'กำลังรับส่งข้อมูลวิดีโอ...'}
                </span>
                <span>
                  {uploadProgress.totalBytes > 0
                    ? `เหลืออีก ${formatBytes(uploadProgress.remainingBytes)}${
                        uploadProgress.subLabel ? ` · ${uploadProgress.subLabel}` : ''
                      }`
                    : uploadProgress.subLabel || ''}
                </span>
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label htmlFor="upload-video-title" className="block text-sm font-medium text-slate-700 mb-1.5">
                ชื่อวิดีโอในคลัง
              </label>
              <input
                id="upload-video-title"
                type="text"
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={160}
                placeholder="เช่น บันทึกการถ่ายทำหลัก"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="upload-visibility" className="block text-sm font-medium text-slate-700 mb-1.5">
                สิทธิ์การมองเห็นเริ่มต้น
              </label>
              <select
                id="upload-visibility"
                value={visibility}
                onChange={(e) => setVisibility(e.target.value as ShareVisibility)}
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600 focus:border-blue-600"
              >
                <option value="private">ส่วนตัว (Private)</option>
                <option value="unlisted">เฉพาะผู้มีลิงก์ (Unlisted)</option>
                <option value="restricted">เฉพาะบัญชีที่อนุญาต (Restricted)</option>
                <option value="public">สาธารณะ (Public)</option>
              </select>
            </div>
          </div>

          <div className="pt-2 border-t border-slate-200 flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              disabled={submitting}
              onClick={handleSampleIngest}
              className="px-3.5 py-2 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
            >
              {mode === 'url' ? 'ทดสอบนำเข้าจาก URL สตรีมตัวอย่าง' : 'นำเข้าวิดีโอตัวอย่างเข้าคิว 4 ระดับ'}
            </button>

            <div className="flex items-center gap-2.5">
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                disabled={submitting || (mode === 'file' ? !selectedFile : !remoteUrl.trim())}
                className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
              >
                <Upload className="w-4 h-4" />
                {submitting
                  ? 'กำลังนำเข้า...'
                  : mode === 'url'
                    ? 'ดึงวิดีโอจาก URL และแปลง 4 ระดับ'
                    : 'อัปโหลดและแปลง 4 ระดับ'}
              </button>
            </div>
          </div>
        </form>
      </div>
    </div>
  );
}
