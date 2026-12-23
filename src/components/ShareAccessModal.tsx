import { useEffect, useState } from 'react';
import { Check, Copy, ExternalLink, Lock, Plus, Shield, Trash2, X } from 'lucide-react';
import { normalizeAllowedEmails, type ShareVisibility } from '../lib/vaultValidation';
import type { SharePolicyRecord, VideoRecord } from '../types/vault';

interface ShareAccessModalProps {
  isOpen: boolean;
  video: VideoRecord | null;
  share: SharePolicyRecord | null;
  onClose: () => void;
  onSaved: (share: SharePolicyRecord, video: VideoRecord) => void;
  onPreviewShare: (shareId: string) => void;
}

const VISIBILITY_OPTIONS: Array<{
  value: ShareVisibility;
  label: string;
  desc: string;
}> = [
  { value: 'public', label: 'สาธารณะ (Public)', desc: 'ทุกคนที่มีลิงก์หรือเข้าชมคลังสาธารณะสามารถรับชมได้' },
  { value: 'unlisted', label: 'เฉพาะผู้มีลิงก์ (Unlisted)', desc: 'ไม่แสดงในรายการสาธารณะ เปิดรับชมได้เฉพาะผู้ที่มีลิงก์ตรง' },
  { value: 'restricted', label: 'เฉพาะบัญชีที่อนุญาต (Restricted)', desc: 'ต้องลงชื่อเข้าใช้ด้วยอีเมลที่อยู่ในรายการอนุญาตเท่านั้น' },
  { value: 'private', label: 'ส่วนตัว (Private)', desc: 'ดูได้เฉพาะเจ้าของบัญชีเท่านั้น ปิดการเข้าถึงจากภายนอกทั้งหมด' },
];

export function ShareAccessModal({
  isOpen,
  video,
  share,
  onClose,
  onSaved,
  onPreviewShare,
}: ShareAccessModalProps) {
  const [visibility, setVisibility] = useState<ShareVisibility>('private');
  const [usePassword, setUsePassword] = useState(false);
  const [password, setPassword] = useState('');
  const [useExpiration, setUseExpiration] = useState(false);
  const [expiresInput, setExpiresInput] = useState('');
  const [allowedEmails, setAllowedEmails] = useState<string[]>([]);
  const [newEmail, setNewEmail] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!share) return;
    setVisibility(share.visibility);
    setUsePassword(share.hasPassword);
    setPassword('');
    setAllowedEmails(share.allowedEmails || []);
    if (share.expiresAtMs > 0) {
      setUseExpiration(true);
      const dt = new Date(share.expiresAtMs);
      const localIso = new Date(dt.getTime() - dt.getTimezoneOffset() * 60000)
        .toISOString()
        .slice(0, 16);
      setExpiresInput(localIso);
    } else {
      setUseExpiration(false);
      setExpiresInput('');
    }
    setError(null);
  }, [share?.shareId, isOpen]);

  if (!isOpen || !video || !share) return null;

  const shareUrl = `${window.location.origin}/?share=${encodeURIComponent(share.shareId)}`;

  const handleAddEmail = () => {
    const cleaned = normalizeAllowedEmails([...allowedEmails, newEmail]);
    if (cleaned.length === allowedEmails.length && newEmail.trim()) {
      setError('รูปแบบอีเมลไม่ถูกต้อง หรือมีอีเมลนี้อยู่แล้ว (สูงสุด 20 บัญชี)');
      return;
    }
    setError(null);
    setAllowedEmails(cleaned);
    setNewEmail('');
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);

    if (usePassword && !share.hasPassword && password.trim().length < 4) {
      setError('กรุณาตั้งรหัสผ่านอย่างน้อย 4 ตัวอักษร');
      return;
    }

    let expiresAtMs = 0;
    if (useExpiration) {
      const parsed = Date.parse(expiresInput);
      if (!Number.isFinite(parsed)) {
        setError('กรุณาระบุวันและเวลาหมดอายุให้ถูกต้อง');
        return;
      }
      expiresAtMs = parsed;
    }

    setSaving(true);
    try {
      const response = await fetch(`/api/shares/${share.shareId}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          visibility,
          expiresAtMs,
          allowedEmails: visibility === 'restricted' ? allowedEmails : [],
          removePassword: !usePassword,
          password: usePassword && password.trim().length > 0 ? password.trim() : undefined,
        }),
      });
      const data = (await response.json()) as {
        share?: SharePolicyRecord;
        video?: VideoRecord;
        error?: string;
      };
      if (!response.ok || !data.share || !data.video) {
        setError(data.error || 'ไม่สามารถบันทึกการตั้งค่าแชร์ได้');
        setSaving(false);
        return;
      }
      onSaved(data.share, data.video);
      setSaving(false);
      onClose();
    } catch (err) {
      setError(`เกิดข้อผิดพลาดในการบันทึก: ${String(err)}`);
      setSaving(false);
    }
  };

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Clipboard fallback ignored
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4 overflow-y-auto"
      role="dialog"
      aria-modal="true"
      aria-labelledby="share-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-xl max-w-2xl w-full p-6 space-y-5 shadow-lg my-8">
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="flex items-center gap-2 text-xs text-slate-500">
              <Shield className="w-3.5 h-3.5 text-blue-600" />
              <span>จัดการสิทธิ์และการแชร์วิดีโอปลอดภัย</span>
            </div>
            <h2 id="share-modal-title" className="text-lg font-semibold text-slate-900 truncate mt-1">
              {video.title}
            </h2>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label="ปิดหน้าต่างจัดการการแชร์"
            className="p-2 text-slate-500 hover:text-slate-900 rounded-lg hover:bg-slate-100 transition-colors"
          >
            <X className="w-5 h-5" />
          </button>
        </div>

        {/* Share URL Box */}
        <div className="p-3.5 bg-slate-50 border border-slate-200 rounded-lg flex flex-wrap items-center justify-between gap-3">
          <code className="text-xs text-slate-700 font-mono truncate flex-1">{shareUrl}</code>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleCopy}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-800 bg-white border border-slate-300 rounded-md hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              {copied ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
              {copied ? 'คัดลอกแล้ว' : 'คัดลอกลิงก์'}
            </button>
            <button
              type="button"
              onClick={() => onPreviewShare(share.shareId)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-blue-700 bg-blue-50 border border-blue-200 rounded-md hover:bg-blue-100 transition-colors whitespace-nowrap"
            >
              <ExternalLink className="w-3.5 h-3.5" />
              เปิดหน้าลิงก์แชร์
            </button>
          </div>
        </div>

        <form onSubmit={handleSave} className="space-y-5">
          {/* Visibility Levels */}
          <fieldset className="space-y-2">
            <legend className="text-sm font-medium text-slate-900 mb-2">
              ระดับสิทธิ์การมองเห็น
            </legend>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              {VISIBILITY_OPTIONS.map((opt) => (
                <label
                  key={opt.value}
                  className={`flex items-start gap-2.5 p-3 rounded-lg border cursor-pointer transition-colors ${
                    visibility === opt.value
                      ? 'border-blue-600 bg-blue-50/40'
                      : 'border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  <input
                    type="radio"
                    name="share-visibility"
                    value={opt.value}
                    checked={visibility === opt.value}
                    onChange={() => setVisibility(opt.value)}
                    className="mt-0.5 accent-blue-600"
                  />
                  <div>
                    <div className="text-sm font-medium text-slate-900">{opt.label}</div>
                    <div className="text-xs text-slate-500 mt-0.5">{opt.desc}</div>
                  </div>
                </label>
              ))}
            </div>
          </fieldset>

          {/* Restricted Email Allowlist */}
          {visibility === 'restricted' && (
            <div className="p-4 bg-slate-50 border border-slate-200 rounded-lg space-y-3">
              <label htmlFor="allowed-email-input" className="block text-sm font-medium text-slate-900">
                บัญชีที่อนุญาตให้รับชม (สูงสุด 20 อีเมล)
              </label>
              <div className="flex gap-2">
                <input
                  id="allowed-email-input"
                  type="email"
                  value={newEmail}
                  onChange={(e) => setNewEmail(e.target.value)}
                  placeholder="viewer@company.com"
                  className="flex-1 px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                />
                <button
                  type="button"
                  onClick={handleAddEmail}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-sm font-medium text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap"
                >
                  <Plus className="w-4 h-4" />
                  เพิ่มบัญชี
                </button>
              </div>
              {allowedEmails.length > 0 ? (
                <ul className="divide-y divide-slate-200 bg-white border border-slate-200 rounded-lg">
                  {allowedEmails.map((email) => (
                    <li key={email} className="px-3 py-2 flex items-center justify-between text-sm">
                      <span className="font-mono text-xs text-slate-700">{email}</span>
                      <button
                        type="button"
                        onClick={() => setAllowedEmails(allowedEmails.filter((e) => e !== email))}
                        aria-label={`นำอีเมล ${email} ออก`}
                        className="text-slate-400 hover:text-red-600 p-1 rounded"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="text-xs text-slate-500">ยังไม่ได้เพิ่มบัญชีผู้รับชมที่อนุญาต</p>
              )}
            </div>
          )}

          {/* Password & Expiration Controls */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 pt-2 border-t border-slate-200">
            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={usePassword}
                  onChange={(e) => setUsePassword(e.target.checked)}
                  className="accent-blue-600"
                />
                <Lock className="w-4 h-4 text-slate-500" />
                เปิดรหัสผ่านก่อนรับชม
              </label>
              {usePassword && (
                <div>
                  <label htmlFor="share-password-input" className="sr-only">
                    รหัสผ่านสำหรับเปิดดูวิดีโอ
                  </label>
                  <input
                    id="share-password-input"
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      share.hasPassword ? 'กรอกใหม่หากต้องการเปลี่ยนรหัสผ่าน' : 'ตั้งรหัสผ่าน (อย่างน้อย 4 ตัวอักษร)'
                    }
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}
            </div>

            <div className="space-y-2">
              <label className="flex items-center gap-2 text-sm font-medium text-slate-900 cursor-pointer">
                <input
                  type="checkbox"
                  checked={useExpiration}
                  onChange={(e) => {
                    const checked = e.target.checked;
                    setUseExpiration(checked);
                    if (checked && !expiresInput) {
                      const tomorrow = new Date(Date.now() + 24 * 3600_000);
                      const localIso = new Date(tomorrow.getTime() - tomorrow.getTimezoneOffset() * 60000)
                        .toISOString()
                        .slice(0, 16);
                      setExpiresInput(localIso);
                    }
                  }}
                  className="accent-blue-600"
                />
                กำหนดวันและเวลาหมดอายุ
              </label>
              {useExpiration && (
                <div>
                  <label htmlFor="share-expires-input" className="sr-only">
                    วันเวลาหมดอายุของลิงก์
                  </label>
                  <input
                    id="share-expires-input"
                    type="datetime-local"
                    value={expiresInput}
                    onChange={(e) => setExpiresInput(e.target.value)}
                    className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-lg font-mono focus:outline-none focus:ring-2 focus:ring-blue-600"
                  />
                </div>
              )}
            </div>
          </div>

          {error && (
            <div role="alert" className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-sm">
              {error}
            </div>
          )}

          <div className="pt-2 border-t border-slate-200 flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap"
            >
              ยกเลิก
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 text-sm font-medium text-white bg-blue-600 hover:bg-blue-700 rounded-lg transition-colors whitespace-nowrap disabled:opacity-50"
            >
              {saving ? 'กำลังบันทึก...' : 'บันทึกนโยบายการแชร์'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
