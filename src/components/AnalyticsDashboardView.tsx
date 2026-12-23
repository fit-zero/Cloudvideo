import { useEffect, useState } from 'react';
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { Play, RefreshCw } from 'lucide-react';
import type { AnalyticsDashboardData, VideoRecord } from '../types/vault';
import type { ShareVisibility } from '../lib/vaultValidation';

interface AnalyticsDashboardViewProps {
  ownerId: string;
  videos: VideoRecord[];
  onPlayVideo: (video: VideoRecord) => void;
}

const VISIBILITY_THAI: Record<ShareVisibility, string> = {
  public: 'สาธารณะ',
  unlisted: 'เฉพาะผู้มีลิงก์',
  restricted: 'เฉพาะบัญชีที่อนุญาต',
  private: 'ส่วนตัว',
};

export function AnalyticsDashboardView({
  ownerId,
  videos,
  onPlayVideo,
}: AnalyticsDashboardViewProps) {
  const [days, setDays] = useState<7 | 14 | 30>(7);
  const [data, setData] = useState<AnalyticsDashboardData | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const loadAnalytics = async (rangeDays: number) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ days: String(rangeDays) });
      if (ownerId) params.set('ownerId', ownerId);
      const res = await fetch(`/api/analytics?${params.toString()}`);
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const payload = (await res.json()) as AnalyticsDashboardData;
      setData(payload);
    } catch (err) {
      setError(`ไม่สามารถโหลดสถิติการรับชมได้: ${String(err)}`);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadAnalytics(days);
  }, [days, ownerId, videos.length]);

  const videoMap = new Map(videos.map((v) => [v.videoId, v]));

  return (
    <div className="space-y-6">
      {/* Header & Timeframe Selector */}
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-semibold text-slate-900">
            วิเคราะห์ยอดรับชมและความนิยมสตรีม (Video Analytics)
          </h2>
          <p className="text-sm text-slate-600 mt-1">
            ติดตามแนวโน้มการเปิดรับชมรายวัน สัดส่วนการเข้าชมผ่านลิงก์แชร์ และระดับความคมชัด ABR ที่ผู้ชมเลือกใช้
          </p>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <div
            className="flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg"
            role="group"
            aria-label="ช่วงเวลาย้อนหลัง"
          >
            {([7, 14, 30] as const).map((d) => (
              <button
                key={d}
                type="button"
                onClick={() => setDays(d)}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  days === d
                    ? 'bg-white text-slate-900 shadow-sm'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {d} วันล่าสุด
              </button>
            ))}
          </div>

          <button
            type="button"
            onClick={() => void loadAnalytics(days)}
            aria-label="รีเฟรชข้อมูลวิเคราะห์ยอดรับชม"
            className="p-2 text-slate-600 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {error ? (
        <div role="alert" className="bg-red-50 border border-red-200 rounded-xl p-5 text-sm text-red-800">
          {error}
        </div>
      ) : loading && !data ? (
        <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
          {[1, 2, 3, 4].map((n) => (
            <div key={n} className="bg-white border border-slate-200 rounded-xl h-24 animate-pulse" />
          ))}
        </div>
      ) : data ? (
        <>
          {/* KPI Summary Row */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">ยอดรับชมสะสมทั้งหมด</div>
              <div className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
                {data.totalViews.toLocaleString()}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">ยอดรับชมผ่านลิงก์แชร์</div>
              <div className="text-2xl font-semibold text-blue-700 font-mono tabular-nums mt-1">
                {data.totalShareViews.toLocaleString()}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">ความคมชัดยอดนิยม</div>
              <div className="text-2xl font-semibold text-slate-900 font-mono tabular-nums mt-1">
                {data.topTier}
              </div>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <div className="text-xs text-slate-500">วิดีโอยอดนิยมสูงสุด</div>
              <div className="text-sm font-semibold text-slate-900 truncate mt-2" title={data.topVideoTitle}>
                {data.topVideoTitle}
              </div>
            </div>
          </div>

          {/* Recharts Visualization Row */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
            {/* AreaChart: View Count Trend Over Time */}
            <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    แนวโน้มยอดรับชมสตรีมรายวัน
                  </h3>
                  <p className="text-xs text-slate-500 mt-0.5">
                    เปรียบเทียบยอดรับชมรวมกับยอดที่เปิดผ่านลิงก์แชร์ย้อนหลัง {days} วัน
                  </p>
                </div>
                <div className="flex items-center gap-4 text-xs text-slate-600">
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-blue-600 inline-block" />
                    ยอดรับชมรวม
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-2.5 h-2.5 rounded-sm bg-teal-600 inline-block" />
                    ผ่านลิงก์แชร์
                  </span>
                </div>
              </div>

              <div className="h-72 w-full" data-testid="analytics-trend-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.dailySeries} margin={{ top: 10, right: 12, left: -16, bottom: 0 }}>
                    <defs>
                      <linearGradient id="viewsTotalGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#2563eb" stopOpacity={0.22} />
                        <stop offset="95%" stopColor="#2563eb" stopOpacity={0.0} />
                      </linearGradient>
                      <linearGradient id="viewsShareGrad" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="5%" stopColor="#0d9488" stopOpacity={0.2} />
                        <stop offset="95%" stopColor="#0d9488" stopOpacity={0.0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis
                      dataKey="label"
                      tick={{ fontSize: 12, fill: '#64748b' }}
                      axisLine={{ stroke: '#cbd5e1' }}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 12, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Area
                      type="monotone"
                      dataKey="totalViews"
                      name="ยอดรับชมรวม"
                      stroke="#2563eb"
                      strokeWidth={2}
                      fillOpacity={1}
                      fill="url(#viewsTotalGrad)"
                    />
                    <Area
                      type="monotone"
                      dataKey="shareViews"
                      name="ผ่านลิงก์แชร์"
                      stroke="#0d9488"
                      strokeWidth={2}
                      fillOpacity={1}
                      fill="url(#viewsShareGrad)"
                    />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
            </div>

            {/* BarChart: Views by ABR Quality Tier */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div>
                <h3 className="text-base font-semibold text-slate-900">
                  ยอดรับชมแยกตามระดับความคมชัด
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  จำนวนการเล่นสตรีมในแต่ละระดับ ABR
                </p>
              </div>

              <div className="h-72 w-full" data-testid="analytics-tier-chart">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={data.tierTotals} margin={{ top: 10, right: 8, left: -16, bottom: 0 }}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" vertical={false} />
                    <XAxis
                      dataKey="tier"
                      tick={{ fontSize: 12, fill: '#334155' }}
                      axisLine={{ stroke: '#cbd5e1' }}
                      tickLine={false}
                    />
                    <YAxis
                      allowDecimals={false}
                      tick={{ fontSize: 12, fill: '#64748b' }}
                      axisLine={false}
                      tickLine={false}
                    />
                    <Tooltip
                      contentStyle={{
                        backgroundColor: '#ffffff',
                        border: '1px solid #e2e8f0',
                        borderRadius: '8px',
                        fontSize: '12px',
                      }}
                    />
                    <Bar
                      dataKey="views"
                      name="จำนวนครั้งที่เล่น"
                      fill="#2563eb"
                      radius={[6, 6, 0, 0]}
                    />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          </div>

          {/* Ranked Video Popularity Table */}
          <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-semibold text-slate-900">
                อันดับความนิยมแยกตามวิดีโอ
              </h3>
            </div>
            <table className="w-full text-left border-collapse text-sm">
              <thead>
                <tr className="text-xs font-medium text-slate-500 border-b border-slate-200 bg-slate-50">
                  <th className="py-3 px-4">ชื่อวิดีโอ</th>
                  <th className="py-3 px-4">สิทธิ์</th>
                  <th className="py-3 px-4 text-right">รับชมตรง</th>
                  <th className="py-3 px-4 text-right">ผ่านลิงก์แชร์</th>
                  <th className="py-3 px-4 text-right">ยอดรับชมรวม</th>
                  <th className="py-3 px-4 text-right">เปิดเล่น</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.perVideo.map((row) => {
                  const vidObj = videoMap.get(row.videoId);
                  return (
                    <tr key={row.videoId} className="hover:bg-slate-50">
                      <td className="py-3 px-4 font-medium text-slate-900 max-w-xs truncate">
                        {row.title}
                      </td>
                      <td className="py-3 px-4 text-slate-600 whitespace-nowrap">
                        {VISIBILITY_THAI[row.visibility]}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {row.directViews.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums text-slate-700">
                        {row.shareViews.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right font-mono tabular-nums font-semibold text-slate-900">
                        {row.totalViews.toLocaleString()}
                      </td>
                      <td className="py-3 px-4 text-right whitespace-nowrap">
                        {vidObj && (
                          <button
                            type="button"
                            onClick={() => onPlayVideo(vidObj)}
                            aria-label={`เล่นวิดีโอยอดนิยม ${row.title}`}
                            className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-md transition-colors"
                          >
                            <Play className="w-3 h-3" />
                            เล่นวิดีโอ
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      ) : null}
    </div>
  );
}
