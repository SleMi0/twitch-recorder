export interface HlsLevelInfo {
  height?: number;
  width?: number;
  frameRate?: number;
  bitrate?: number;
  name?: string;
}

/**
 * Chooses the best HLS level for the requested quality profile: within the
 * maxHeight cap pick the highest resolution, then highest frame rate, then
 * highest bitrate. maxHeight=null (source60) allows native source height.
 */
export function selectHlsLevelIndex(
  levels: HlsLevelInfo[],
  maxHeight: number | null,
): number {
  if (levels.length === 0) return -1;
  const indexed = levels.map((level, index) => ({ level, index }));
  const withinCap = indexed.filter(
    ({ level }) =>
      maxHeight === null ||
      !level.height ||
      level.height <= maxHeight,
  );
  const pool = withinCap.length > 0 ? withinCap : indexed;
  let best = pool[0];
  for (const candidate of pool.slice(1)) {
    const a = candidate.level;
    const b = best.level;
    const aHeight = a.height ?? 0;
    const bHeight = b.height ?? 0;
    if (aHeight !== bHeight) {
      if (aHeight > bHeight) best = candidate;
      continue;
    }
    const aFps = a.frameRate ?? 0;
    const bFps = b.frameRate ?? 0;
    if (aFps !== bFps) {
      if (aFps > bFps) best = candidate;
      continue;
    }
    if ((a.bitrate ?? 0) > (b.bitrate ?? 0)) best = candidate;
  }
  return best.index;
}
