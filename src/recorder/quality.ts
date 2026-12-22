export type RecordingQuality = 'high' | 'low' | 'high60' | 'source60';

export interface QualityProfile {
  /** Max canvas/video height, or null to keep the native source size. */
  maxHeight: number | null;
  fps: number;
  videoBitsPerSecond: number;
}

export const QUALITY_PROFILES: Record<RecordingQuality, QualityProfile> = {
  high: { maxHeight: 1080, fps: 30, videoBitsPerSecond: 6_000_000 },
  low: { maxHeight: 720, fps: 24, videoBitsPerSecond: 4_000_000 },
  high60: { maxHeight: 1080, fps: 60, videoBitsPerSecond: 10_000_000 },
  source60: { maxHeight: null, fps: 60, videoBitsPerSecond: 12_000_000 },
};

export function isRecordingQuality(value: unknown): value is RecordingQuality {
  return value === 'high' || value === 'low' || value === 'high60' || value === 'source60';
}

export function qualityProfile(quality: RecordingQuality | undefined): QualityProfile {
  const key: RecordingQuality = isRecordingQuality(quality) ? quality : 'high';
  return QUALITY_PROFILES[key];
}
