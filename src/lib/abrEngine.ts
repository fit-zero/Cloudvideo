import type { QualityTier } from './vaultValidation';

export type AbrMode = 'auto' | QualityTier;

export interface TierSpec {
  tier: QualityTier;
  width: number;
  height: number;
  targetBitrateKbps: number;
  label: string;
}

export const TIER_SPECS: Record<QualityTier, TierSpec> = {
  '360p': { tier: '360p', width: 640, height: 360, targetBitrateKbps: 650, label: '360p SD' },
  '480p': { tier: '480p', width: 854, height: 480, targetBitrateKbps: 1200, label: '480p ED' },
  '720p': { tier: '720p', width: 1280, height: 720, targetBitrateKbps: 2500, label: '720p HD' },
  '1080p': { tier: '1080p', width: 1920, height: 1080, targetBitrateKbps: 4800, label: '1080p Full HD' },
};

export interface AbrSelectionInput {
  mode: AbrMode;
  measuredBandwidthKbps: number;
  bufferAheadSec: number;
  currentTier: QualityTier;
  availableTiers: QualityTier[];
  tierBitratesKbps?: Partial<Record<QualityTier, number>>;
  safetyFactor?: number;
}

export interface AbrSelectionDecision {
  selectedTier: QualityTier;
  reason: string;
  switched: boolean;
}

const ORDERED_TIERS: QualityTier[] = ['360p', '480p', '720p', '1080p'];

/**
 * Media3 / ExoPlayer-inspired Adaptive Bitrate selector:
 * - Honors manual mode if that tier is available; otherwise picks closest available.
 * - In 'auto' mode, applies a bandwidth safety factor (0.75) and buffer health thresholds:
 *   - Buffer < 1.5s: emergency step-down to lowest safe tier to prevent rebuffering.
 *   - Step-up requires bufferAheadSec >= 3.5s and effective bandwidth >= tierBitrate.
 *   - Step-down occurs immediately when effective bandwidth falls below current tier bitrate.
 */
export function selectAbrTier(input: AbrSelectionInput): AbrSelectionDecision {
  const available = ORDERED_TIERS.filter((t) => input.availableTiers.includes(t));
  if (available.length === 0) {
    return {
      selectedTier: input.currentTier,
      reason: 'ยังไม่มีระดับความคมชัดที่แปลงเสร็จพร้อมเล่น',
      switched: false,
    };
  }

  if (input.mode !== 'auto') {
    const chosen = available.includes(input.mode) ? input.mode : available[available.length - 1];
    return {
      selectedTier: chosen,
      reason: `โหมดเลือกเอง (${chosen})`,
      switched: chosen !== input.currentTier,
    };
  }

  const safety = input.safetyFactor ?? 0.75;
  const effectiveBw = Math.max(0, input.measuredBandwidthKbps) * safety;
  const getBitrate = (t: QualityTier) => input.tierBitratesKbps?.[t] || TIER_SPECS[t].targetBitrateKbps;

  // Emergency low-buffer protection
  if (input.bufferAheadSec < 1.5) {
    const lowest = available[0];
    return {
      selectedTier: lowest,
      reason: `บัฟเฟอร์ต่ำ (${input.bufferAheadSec.toFixed(1)}s) ลดระดับเป็น ${lowest} เพื่อป้องกันการสะดุด`,
      switched: lowest !== input.currentTier,
    };
  }

  // Pick highest available tier whose bitrate <= effectiveBw
  let bandwidthTarget = available[0];
  for (const tier of available) {
    if (getBitrate(tier) <= effectiveBw) {
      bandwidthTarget = tier;
    }
  }

  const currentValid = available.includes(input.currentTier) ? input.currentTier : available[0];
  const currentIdx = available.indexOf(currentValid);
  const targetIdx = available.indexOf(bandwidthTarget);

  // Hysteresis: stepping UP requires healthy buffer >= 3.5s
  if (targetIdx > currentIdx && input.bufferAheadSec < 3.5) {
    return {
      selectedTier: currentValid,
      reason: `รักษาระดับ ${currentValid} ระหว่างสะสมบัฟเฟอร์ (${input.bufferAheadSec.toFixed(1)}s / 3.5s)`,
      switched: false,
    };
  }

  const switched = bandwidthTarget !== input.currentTier;
  return {
    selectedTier: bandwidthTarget,
    reason: switched
      ? `ปรับความคมชัดอัตโนมัติเป็น ${bandwidthTarget} (แบนด์วิดท์วัดได้ ${Math.round(input.measuredBandwidthKbps)} kbps)`
      : `ABR คงที่ที่ ${bandwidthTarget} (แบนด์วิดท์ ${Math.round(input.measuredBandwidthKbps)} kbps)`,
    switched,
  };
}
