import { useEffect, useState } from 'react';
import { ArrowLeft, Clock, Lock, ShieldAlert, UserCheck } from 'lucide-react';
import type { User } from 'firebase/auth';
import { Jw6VideoPlayer } from './Jw6VideoPlayer';
import type { ShareAccessEvaluationResult } from '../lib/vaultValidation';
import type { SharePolicyRecord, VideoRecord } from '../types/vault';

interface ShareViewerPageProps {
  shareId: string;
  currentUser: User | null;
  onSignIn: () => Promise<void>;
  onBackToVault: () => void;
}

export function ShareViewerPage({
  shareId,
  currentUser,
  onSignIn,
  onBackToVault,
}: ShareViewerPageProps) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [share, setShare] = useState<SharePolicyRecord | null>(null);
  const [access, setAccess] = useState<ShareAccessEvaluationResult | null>(null);
  const [video, setVideo] = useState<VideoRecord | null>(null);
  const [unlocked, setUnlocked] = useState(false);
  const [passwordInput, setPasswordInput] = useState('');
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [verifying, setVerifying] = useState(false);

  const loadShareState = async (isUnlocked = unlocked) => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams();
      if (currentUser?.uid) params.set('viewerId', currentUser.uid);
      if (currentUser?.email) params.set('viewerEmail', currentUser.email);
      if (isUnlocked) params.set('unlocked', '1');

      const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}?${params.toString()}`);
      const payload = (await res.json()) as {
        share?: SharePolicyRecord;
        access?: ShareAccessEvaluationResult;
        video?: VideoRecord;
        error?: string;
      };
      if (!res.ok || !payload.share || !payload.access) {
        setError(payload.error || 'ไม่พบลิงก์แชร์วิดีโอนี้');
        setLoading(false);
        return;
      }
      setShare(payload.share);
      setAccess(payload.access);
      setVideo(payload.video || null);
      setLoading(false);
    } catch (err) {
      setError(`ไม่สามารถโหลดข้อมูลลิงก์แชร์ได้: ${String(err)}`);
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadShareState(unlocked);
  }, [shareId, currentUser?.uid, currentUser?.email, unlocked]);

  const handlePasswordSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setPasswordError(null);
    setVerifying(true);
    try {
      const res = await fetch(`/api/shares/${encodeURIComponent(shareId)}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ password: passwordInput }),
      });
      const payload = (await res.json()) as { verified?: boolean; error?: string };
      if (!res.ok || !payload.verified) {
        setPasswordError(payload.error || 'รหัสผ่านไม่ถูกต้อง');
        setVerifying(false);
        return;
      }
      setVerifying(false);
      setUnlocked(true);
    } catch (err) {
      setPasswordError(`เกิดข้อผิดพลาดในการตรวจสอบรหัสผ่าน: ${String(err)}`);
      setVerifying(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200 px-6 py-4">
        <div className="max-w-5xl mx-auto flex items-center justify-between gap-4">
          <button
            type="button"
            onClick={onBackToVault}
            className="inline-flex items-center gap-2 text-sm font-medium text-slate-700 hover:text-slate-900 whitespace-nowrap"
          >
            <ArrowLeft className="w-4 h-4" />
            กลับไปยังคลังวิดีโอ
          </button>
          <span className="text-sm font-semibold text-slate-900 whitespace-nowrap">
            KlangVault Secure Stream
          </span>
        </div>
      </header>

      <main className="max-w-5xl mx-auto px-6 py-10">
        {loading ? (
          <div className="bg-white border border-slate-200 rounded-xl p-12 text-center text-sm text-slate-500">
            กำลังตรวจสอบสิทธิ์และนโยบายการเข้าถึงลิงก์...
          </div>
        ) : error ? (
          <div className="bg-white border border-slate-200 rounded-xl p-10 max-w-lg mx-auto text-center space-y-3">
            <ShieldAlert className="w-10 h-10 text-red-600 mx-auto" />
            <h1 className="text-lg font-semibold text-slate-900">ไม่สามารถเปิดลิงก์แชร์ได้</h1>
            <p className="text-sm text-slate-600">{error}</p>
          </div>
        ) : access && !access.allowed ? (
          <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md mx-auto space-y-5">
            {access.reason === 'expired' && (
              <div className="text-center space-y-3">
                <Clock className="w-10 h-10 text-amber-600 mx-auto" />
                <h1 className="text-lg font-semibold text-slate-900">ลิงก์แชร์นี้หมดอายุแล้ว</h1>
                <p className="text-sm text-slate-600">
                  เจ้าของวิดีโอได้กำหนดวันหมดอายุสำหรับลิงก์นี้ กรุณาขอลิงก์ใหม่จากผู้แชร์
                </p>
              </div>
            )}

            {access.reason === 'private' && (
              <div className="text-center space-y-3">
                <Lock className="w-10 h-10 text-slate-600 mx-auto" />
                <h1 className="text-lg font-semibold text-slate-900">วิดีโอนี้ตั้งค่าเป็นส่วนตัว</h1>
                <p className="text-sm text-slate-600">
                  เฉพาะเจ้าของวิดีโอเท่านั้นที่สามารถรับชมได้ในขณะนี้
                </p>
              </div>
            )}

            {(access.reason === 'auth_required' || access.reason === 'email_not_allowed') && (
              <div className="text-center space-y-4">
                <UserCheck className="w-10 h-10 text-blue-600 mx-auto" />
                <h1 className="text-lg font-semibold text-slate-900">จำกัดเฉพาะบัญชีที่ได้รับอนุญาต</h1>
                <p className="text-sm text-slate-600">
                  {access.reason === 'auth_required'
                    ? 'กรุณาลงชื่อเข้าใช้ด้วยบัญชี Google ที่ได้รับอนุญาตเพื่อรับชมวิดีโอนี้'
                    : `บัญชี ${currentUser?.email} ไม่อยู่ในรายการอีเมลที่ได้รับอนุญาตสำหรับลิงก์นี้`}
                </p>
                {access.reason === 'auth_required' && (
                  <button
                    type="button"
                    onClick={() => void onSignIn()}
                    className="w-full px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors"
                  >
                    เข้าสู่ระบบด้วย Google
                  </button>
                )}
              </div>
            )}

            {access.reason === 'password_required' && (
              <form onSubmit={handlePasswordSubmit} className="space-y-4">
                <div className="text-center space-y-2">
                  <Lock className="w-9 h-9 text-blue-600 mx-auto" />
                  <h1 className="text-lg font-semibold text-slate-900">ลิงก์นี้ป้องกันด้วยรหัสผ่าน</h1>
                  <p className="text-sm text-slate-600">
                    กรอกรหัสผ่านเพื่อปลดล็อกการสตรีมวิดีโอ "{video?.title}"
                  </p>
                </div>

                <div>
                  <label htmlFor="viewer-password-input" className="block text-sm font-medium text-slate-700 mb-1.5">
                    รหัสผ่านรับชม
                  </label>
                  <input
                    id="viewer-password-input"
                    type="password"
                    value={passwordInput}
                    onChange={(e) => setPasswordInput(e.target.value)}
                    placeholder="กรอกรหัสผ่าน"
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                    required
                  />
                </div>

                {passwordError && (
                  <p role="alert" className="text-sm text-red-600">
                    {passwordError}
                  </p>
                )}

                <button
                  type="submit"
                  disabled={verifying}
                  className="w-full px-4 py-2.5 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors disabled:opacity-50"
                >
                  {verifying ? 'กำลังตรวจสอบ...' : 'ปลดล็อกและรับชมวิดีโอ'}
                </button>
              </form>
            )}
          </div>
        ) : (
          video && share && (
            <div className="space-y-4">
              <div className="text-xs text-slate-500 flex flex-wrap items-center gap-2">
                <span>ลิงก์แชร์ปลอดภัย: {share.shareId}</span>
                <span aria-hidden="true">·</span>
                <span>
                  สิทธิ์:{' '}
                  {share.visibility === 'public'
                    ? 'สาธารณะ'
                    : share.visibility === 'unlisted'
                      ? 'เฉพาะผู้มีลิงก์'
                      : share.visibility === 'restricted'
                        ? 'เฉพาะบัญชีที่อนุญาต'
                        : 'ส่วนตัว'}
                </span>
                {share.expiresAtMs > 0 && (
                  <>
                    <span aria-hidden="true">·</span>
                    <span className="font-mono tabular-nums">
                      หมดอายุ {new Date(share.expiresAtMs).toLocaleString('th-TH')}
                    </span>
                  </>
                )}
              </div>
              <Jw6VideoPlayer video={video} inline />
            </div>
          )
        )}
      </main>
    </div>
  );
}
