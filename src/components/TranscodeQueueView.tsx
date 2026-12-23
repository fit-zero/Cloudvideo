import { CheckCircle2, Clock, Loader2, Play, AlertTriangle } from 'lucide-react';
import { QUALITY_TIERS, formatBytes } from '../lib/vaultValidation';
import type { VideoRecord } from '../types/vault';

interface TranscodeQueueViewProps {
  videos: VideoRecord[];
  onPlayVideo: (video: VideoRecord) => void;
  onTriggerDemoIngest: () => void;
}

export function TranscodeQueueView({
  videos,
  onPlayVideo,
  onTriggerDemoIngest,
}: TranscodeQueueViewProps) {
  const statusLabel = (status: string) => {
    if (status === 'completed') return 'เสร็จสมบูรณ์';
    if (status === 'processing') return 'กำลังแปลงไฟล์';
    if (status === 'failed') return 'ล้มเหลว';
    return 'รอคิว WorkManager';
  };

  const statusColor = (status: string) => {
    if (status === 'completed') return 'text-emerald-700';
    if (status === 'processing') return 'text-amber-700';
    if (status === 'failed') return 'text-red-700';
    return 'text-slate-600';
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            คิวแปลงไฟล์เบื้องหลัง 4 ระดับ (360p / 480p / 720p / 1080p)
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            ประมวลผลแบบอะซิงโครนัสโดยไม่บล็อกการใช้งานแอป พร้อมบันทึกความคืบหน้า บิตเรต และขนาดไฟล์แต่ละระดับ
          </p>
        </div>
        <button
          type="button"
          onClick={onTriggerDemoIngest}
          className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap shrink-0"
        >
          จำลองคิวแปลงวิดีโอใหม่ 4 ระดับ
        </button>
      </div>

      {videos.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-3">
          <p className="text-base font-medium text-slate-900">ยังไม่มีงานในคิวแปลงไฟล์</p>
          <p className="text-sm text-slate-500">
            อัปโหลดวิดีโอใหม่เพื่อเริ่มต้นคิวแปลงไฟล์ 360p, 480p, 720p และ 1080p อัตโนมัติ
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {videos.map((video) => (
            <div
              key={video.videoId}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 font-mono tabular-nums">
                    <span>{video.originalFileName}</span>
                    {video.sourcePlatform && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-blue-700 font-sans font-medium">{video.sourcePlatform}</span>
                      </>
                    )}
                    <span aria-hidden="true">·</span>
                    <span>{video.mimeType}</span>
                    <span aria-hidden="true">·</span>
                    <span>ต้นฉบับ {formatBytes(video.originalSizeBytes)}</span>
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 mt-1 truncate">
                    {video.title}
                  </h3>
                </div>

                <div className="flex items-center gap-4 shrink-0">
                  <div className="text-right">
                    <div className={`text-sm font-medium ${statusColor(video.transcodeStatus)}`}>
                      {statusLabel(video.transcodeStatus)} ({video.overallProgress}%)
                    </div>
                    <div className="w-36 h-1.5 bg-slate-100 rounded-full overflow-hidden mt-1.5">
                      <div
                        className={`h-full transition-all duration-300 ${
                          video.transcodeStatus === 'completed'
                            ? 'bg-emerald-600'
                            : video.transcodeStatus === 'failed'
                              ? 'bg-red-600'
                              : 'bg-blue-600'
                        }`}
                        style={{ width: `${video.overallProgress}%` }}
                      />
                    </div>
                  </div>

                  <button
                    type="button"
                    onClick={() => onPlayVideo(video)}
                    aria-label={`เปิดสตรีม ${video.title}`}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium text-slate-800 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors whitespace-nowrap"
                  >
                    <Play className="w-3.5 h-3.5" />
                    เล่นวิดีโอ
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto border-t border-slate-100 pt-3">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="text-xs font-medium text-slate-500 border-b border-slate-200">
                      <th className="py-2 pr-4">ระดับความคมชัด</th>
                      <th className="py-2 pr-4">ความละเอียด</th>
                      <th className="py-2 pr-4">สถานะงาน</th>
                      <th className="py-2 pr-4 text-right">ความคืบหน้า</th>
                      <th className="py-2 pr-4 text-right">บิตเรต</th>
                      <th className="py-2 text-right">ขนาดไฟล์</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {QUALITY_TIERS.map((tier) => {
                      const r = video.renditions[tier];
                      return (
                        <tr key={tier} className="hover:bg-slate-50">
                          <td className="py-2.5 pr-4 font-semibold text-slate-900 font-mono">
                            {tier}
                          </td>
                          <td className="py-2.5 pr-4 text-slate-600 font-mono tabular-nums">
                            {r.width}×{r.height}
                          </td>
                          <td className="py-2.5 pr-4">
                            <span className={`inline-flex items-center gap-1.5 text-xs font-medium ${statusColor(r.status)}`}>
                              {r.status === 'completed' && <CheckCircle2 className="w-3.5 h-3.5" />}
                              {r.status === 'processing' && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                              {r.status === 'queued' && <Clock className="w-3.5 h-3.5" />}
                              {r.status === 'failed' && <AlertTriangle className="w-3.5 h-3.5" />}
                              {statusLabel(r.status)}
                            </span>
                          </td>
                          <td className="py-2.5 pr-4 text-right font-mono tabular-nums text-slate-700">
                            {r.progress}%
                          </td>
                          <td className="py-2.5 pr-4 text-right font-mono tabular-nums text-slate-700">
                            {r.bitrateKbps > 0 ? `${r.bitrateKbps.toLocaleString()} kbps` : '—'}
                          </td>
                          <td className="py-2.5 text-right font-mono tabular-nums text-slate-700">
                            {r.fileSizeBytes > 0 ? formatBytes(r.fileSizeBytes) : '—'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
