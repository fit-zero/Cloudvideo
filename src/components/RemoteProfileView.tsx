import { useEffect, useState } from 'react';
import type { User } from 'firebase/auth';
import { CheckCircle2, Cloud, LogIn, LogOut, Save } from 'lucide-react';
import type { AbrMode } from '../lib/abrEngine';
import type { ShareVisibility } from '../lib/vaultValidation';
import { formatBytes } from '../lib/vaultValidation';
import type { RemoteUserProfile, VideoRecord } from '../types/vault';

const DEFAULT_AVATAR_URL = '/src/assets/images/avatar_creator_profile_1797587810435.jpg';

interface RemoteProfileViewProps {
  user: User | null;
  profile: RemoteUserProfile | null;
  videos: VideoRecord[];
  firestoreConnected: boolean;
  onSignIn: () => Promise<void>;
  onSignOut: () => Promise<void>;
  onSaveProfile: (prefs: {
    displayName: string;
    defaultAbrMode: AbrMode;
    defaultVisibility: ShareVisibility;
    autoTranscode: boolean;
  }) => Promise<void>;
}

export function RemoteProfileView({
  user,
  profile,
  videos,
  firestoreConnected,
  onSignIn,
  onSignOut,
  onSaveProfile,
}: RemoteProfileViewProps) {
  const [displayName, setDisplayName] = useState(profile?.displayName || 'Creator Studio');
  const [defaultAbrMode, setDefaultAbrMode] = useState<AbrMode>(profile?.defaultAbrMode || 'auto');
  const [defaultVisibility, setDefaultVisibility] = useState<ShareVisibility>(
    profile?.defaultVisibility || 'private',
  );
  const [autoTranscode, setAutoTranscode] = useState(profile?.autoTranscode ?? true);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [avatarFailed, setAvatarFailed] = useState(false);

  useEffect(() => {
    if (!profile) return;
    setDisplayName(profile.displayName);
    setDefaultAbrMode(profile.defaultAbrMode);
    setDefaultVisibility(profile.defaultVisibility);
    setAutoTranscode(profile.autoTranscode);
  }, [profile]);

  const totalVaultBytes = videos.reduce((acc, v) => {
    const renditionSum = Object.values(v.renditions).reduce((s, r) => s + r.fileSizeBytes, 0);
    return acc + v.originalSizeBytes + renditionSum;
  }, 0);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setSavedNotice(false);
    try {
      await onSaveProfile({
        displayName,
        defaultAbrMode,
        defaultVisibility,
        autoTranscode,
      });
      setSavedNotice(true);
      window.setTimeout(() => setSavedNotice(false), 3000);
    } finally {
      setSaving(false);
    }
  };

  const avatarSrc = !avatarFailed ? user?.photoURL || profile?.photoUrl || DEFAULT_AVATAR_URL : '';

  return (
    <div className="space-y-6 max-w-3xl">
      <div>
        <h2 className="text-xl font-semibold text-slate-900">
          โปรไฟล์ระยะไกลและการซิงค์คลาวด์ (Remote Profile & Firestore)
        </h2>
        <p className="text-sm text-slate-600 mt-1">
          เชื่อมต่อบัญชี Google เพื่อซิงค์ข้อมูลวิดีโอ ความคืบหน้าคิวแปลงไฟล์ และนโยบายแชร์ข้ามอุปกรณ์แบบเรียลไทม์
        </p>
      </div>

      {/* Account Identity Card */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 flex flex-wrap items-center justify-between gap-4">
        <div className="flex items-center gap-4 min-w-0">
          <div className="w-14 h-14 rounded-full overflow-hidden border border-slate-200 bg-slate-100 shrink-0 flex items-center justify-center">
            {avatarSrc ? (
              <img
                src={avatarSrc}
                alt={user?.displayName || 'โปรไฟล์ผู้ใช้งาน'}
                referrerPolicy="no-referrer"
                onError={() => setAvatarFailed(true)}
                className="w-full h-full object-cover"
              />
            ) : (
              <span className="text-base font-semibold text-slate-600">KV</span>
            )}
          </div>
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-slate-900 truncate">
              {user ? user.displayName || displayName : 'โหมดพื้นที่ทำงานท้องถิ่น (ยังไม่ได้ลงชื่อเข้าใช้)'}
            </h3>
            <p className="text-sm text-slate-600 truncate">
              {user ? user.email : 'ลงชื่อเข้าใช้ด้วย Google เพื่อเปิดใช้งานการซิงค์โปรไฟล์ระยะไกลบน Firestore'}
            </p>
            <div className="flex items-center gap-2 text-xs text-slate-500 mt-1 font-mono tabular-nums">
              <Cloud className="w-3.5 h-3.5 text-blue-600" />
              <span>Firestore: {firestoreConnected ? 'เชื่อมต่อแล้ว' : 'ออฟไลน์'}</span>
              <span aria-hidden="true">·</span>
              <span>พื้นที่คลังรวม {formatBytes(totalVaultBytes)}</span>
            </div>
          </div>
        </div>

        {user ? (
          <button
            type="button"
            onClick={() => void onSignOut()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
          >
            <LogOut className="w-4 h-4" />
            ออกจากระบบ
          </button>
        ) : (
          <button
            type="button"
            onClick={() => void onSignIn()}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap"
          >
            <LogIn className="w-4 h-4" />
            เข้าสู่ระบบด้วย Google
          </button>
        )}
      </div>

      {/* Remote Profile Preferences Form */}
      <form onSubmit={handleSubmit} className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
        <h3 className="text-base font-semibold text-slate-900">
          ค่าเริ่มต้นโปรไฟล์ระยะไกลสำหรับสตรีมมิงและการแชร์
        </h3>

        <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
          <div>
            <label htmlFor="profile-display-name" className="block text-sm font-medium text-slate-700 mb-1.5">
              ชื่อที่แสดงในคลัง
            </label>
            <input
              id="profile-display-name"
              type="text"
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              maxLength={100}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            />
          </div>

          <div>
            <label htmlFor="profile-abr-mode" className="block text-sm font-medium text-slate-700 mb-1.5">
              โหมดความคมชัดเริ่มต้น (ABR)
            </label>
            <select
              id="profile-abr-mode"
              value={defaultAbrMode}
              onChange={(e) => setDefaultAbrMode(e.target.value as AbrMode)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="auto">ABR Auto (ปรับตามแบนด์วิดท์อัตโนมัติ)</option>
              <option value="1080p">1080p Full HD</option>
              <option value="720p">720p HD</option>
              <option value="480p">480p ED</option>
              <option value="360p">360p SD</option>
            </select>
          </div>

          <div>
            <label htmlFor="profile-default-visibility" className="block text-sm font-medium text-slate-700 mb-1.5">
              สิทธิ์การแชร์เริ่มต้นเมื่ออัปโหลด
            </label>
            <select
              id="profile-default-visibility"
              value={defaultVisibility}
              onChange={(e) => setDefaultVisibility(e.target.value as ShareVisibility)}
              className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
            >
              <option value="private">ส่วนตัว (Private)</option>
              <option value="unlisted">เฉพาะผู้มีลิงก์ (Unlisted)</option>
              <option value="restricted">เฉพาะบัญชีที่อนุญาต (Restricted)</option>
              <option value="public">สาธารณะ (Public)</option>
            </select>
          </div>

          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2.5 text-sm font-medium text-slate-800 cursor-pointer">
              <input
                type="checkbox"
                checked={autoTranscode}
                onChange={(e) => setAutoTranscode(e.target.checked)}
                className="accent-blue-600"
              />
              ส่งเข้าคิวแปลงไฟล์ 4 ระดับอัตโนมัติทันทีหลังนำเข้า
            </label>
          </div>
        </div>

        <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-4">
          {savedNotice ? (
            <span className="inline-flex items-center gap-1.5 text-sm font-medium text-emerald-700">
              <CheckCircle2 className="w-4 h-4" />
              บันทึกการตั้งค่าโปรไฟล์ระยะไกลเรียบร้อยแล้ว
            </span>
          ) : (
            <span className="text-xs text-slate-500">
              {user ? 'บันทึกตรงขึ้น Firestore อัตโนมัติ' : 'บันทึกชั่วคราวในเครื่อง และจะซิงค์เมื่อเข้าสู่ระบบ'}
            </span>
          )}

          <button
            type="submit"
            disabled={saving}
            className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
          >
            <Save className="w-4 h-4" />
            {saving ? 'กำลังบันทึก...' : 'บันทึกโปรไฟล์ระยะไกล'}
          </button>
        </div>
      </form>
    </div>
  );
}
