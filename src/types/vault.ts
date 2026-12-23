import type { QualityTier, ShareVisibility, TranscodeStatus } from '../lib/vaultValidation';

export interface RenditionRecord {
  tier: QualityTier;
  videoId: string;
  ownerId: string;
  status: TranscodeStatus;
  progress: number;
  bitrateKbps: number;
  fileSizeBytes: number;
  width: number;
  height: number;
  streamUrl: string;
  updatedAtMs: number;
}

export interface SharePolicyRecord {
  shareId: string;
  videoId: string;
  ownerId: string;
  visibility: ShareVisibility;
  hasPassword: boolean;
  expiresAtMs: number;
  allowedEmails: string[];
  createdAtMs: number;
  updatedAtMs: number;
}

export interface VideoRecord {
  videoId: string;
  ownerId: string;
  title: string;
  originalFileName: string;
  mimeType: string;
  extension: string;
  originalSizeBytes: number;
  durationSec: number;
  width: number;
  height: number;
  thumbnailUrl: string;
  transcodeStatus: TranscodeStatus;
  overallProgress: number;
  visibility: ShareVisibility;
  shareId: string;
  sourceUrl?: string;
  sourcePlatform?: string;
  errorMessage?: string;
  viewCount?: number;
  renditions: Record<QualityTier, RenditionRecord>;
  createdAtMs: number;
  updatedAtMs: number;
}

export interface RemoteUserProfile {
  uid: string;
  displayName: string;
  email: string;
  photoUrl: string;
  defaultAbrMode: 'auto' | QualityTier;
  defaultVisibility: ShareVisibility;
  autoTranscode: boolean;
}

export interface DailyViewPoint {
  date: string;
  label: string;
  totalViews: number;
  shareViews: number;
  directViews: number;
}

export interface VideoAnalyticsSummary {
  videoId: string;
  title: string;
  visibility: ShareVisibility;
  totalViews: number;
  shareViews: number;
  directViews: number;
  tierBreakdown: Record<QualityTier, number>;
  lastViewedAtMs: number;
}

export interface AnalyticsDashboardData {
  totalViews: number;
  totalShareViews: number;
  topVideoTitle: string;
  topTier: QualityTier;
  dailySeries: DailyViewPoint[];
  perVideo: VideoAnalyticsSummary[];
  tierTotals: Array<{ tier: QualityTier; views: number }>;
}

