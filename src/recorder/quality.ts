export type RecordingQuality = 'high' | 'low';

export interface QualityProfile {
  maxHeight: number;
  fps: number;
}

export const QUALITY_PROFILES: Record<RecordingQuality, QualityProfile> = {
  high: { maxHeight: 1080, fps: 30 },
  low: { maxHeight: 720, fps: 24 },
};

export function qualityProfile(quality: RecordingQuality | undefined): QualityProfile {
  return QUALITY_PROFILES[quality === 'low' ? 'low' : 'high'];
}
