import type { ChatBadge, NickPaint, PaintLayer, PaintShadow, PaintStop } from '../shared/types';
import { fetchWithTimeout } from '../shared/fetchTimeout';

const TWITCH_CLIENT_ID = 'kimne78kx3ncx6brgo4mv6wki5h1ko';

const STYLE_QUERY =
  'query($id: Id!) { users { user(id: $id) { style { activeBadge { name images { url frameCount mime scale } } activePaint { name data { ' +
  'shadows { color { hex } offsetX offsetY blur } ' +
  'layers { opacity ty { __typename ' +
  '... on PaintLayerTypeSingleColor { color { hex } } ' +
  '... on PaintLayerTypeLinearGradient { angle repeating stops { at color { hex } } } ' +
  '... on PaintLayerTypeRadialGradient { shape repeating stops { at color { hex } } } ' +
  '... on PaintLayerTypeImage { images { url frameCount mime scale } } ' +
  '} } } } } } } }';

export interface CosmeticStyle {
  paint: NickPaint | null;
  badge: ChatBadge | null;
}

interface RawImage {
  url?: string;
  frameCount?: number;
  mime?: string;
  scale?: number;
}

interface RawStop { at?: number; color?: { hex?: string } }
interface RawLayer {
  opacity?: number;
  ty?: {
    __typename?: string;
    color?: { hex?: string };
    angle?: number;
    repeating?: boolean;
    shape?: string;
    stops?: RawStop[];
    images?: RawImage[];
  };
}

function imageScale(img: RawImage): number | null {
  if (typeof img.scale === 'number') return img.scale;
  const match = img.url?.match(/\/(\d)x(?:_static)?\./i);
  return match ? Number(match[1]) : null;
}

function imageFormat(img: RawImage): string {
  const mime = img.mime?.toLowerCase() ?? '';
  if (mime.includes('webp')) return 'webp';
  if (mime.includes('png')) return 'png';
  if (mime.includes('avif')) return 'avif';
  if (mime.includes('gif')) return 'gif';
  const url = img.url?.toLowerCase() ?? '';
  if (url.includes('.webp')) return 'webp';
  if (url.includes('.png')) return 'png';
  if (url.includes('.avif')) return 'avif';
  if (url.includes('.gif')) return 'gif';
  return '';
}

function isStaticImage(img: RawImage): boolean {
  if (img.url && /_static\./i.test(img.url)) return true;
  return img.frameCount === 1;
}

function isAnimatedImage(img: RawImage): boolean {
  return typeof img.frameCount === 'number' && img.frameCount > 1;
}

/** Picks the best static fallback (prefers *_static.webp at the requested scale). */
function pickStaticImage(images: RawImage[], preferredScale: number): string | null {
  const urls = images.filter((img): img is RawImage & { url: string } => !!img.url);
  if (urls.length === 0) return null;
  const score = (img: RawImage & { url: string }): number => {
    let category = 0;
    if (/_static\./i.test(img.url)) category = 4;
    else if (img.frameCount === 1) category = 3;
    else if (img.frameCount === undefined || !isAnimatedImage(img)) category = 2;
    const format = imageFormat(img);
    const formatScore = format === 'webp' ? 3 : format === 'png' ? 2 : format === 'avif' ? 1 : 0;
    const scale = imageScale(img);
    const scaleScore = scale === preferredScale ? 2 : scale === 1 ? 1 : 0;
    return category * 100 + formatScore * 10 + scaleScore;
  };
  let best = urls[0];
  let bestScore = score(best);
  for (const img of urls.slice(1)) {
    const s = score(img);
    if (s > bestScore) {
      best = img;
      bestScore = s;
    }
  }
  return best.url;
}

/** Picks an animated GIF variant (decoded by our own GIF decoder). */
function pickAnimatedGif(images: RawImage[], preferredScale: number): string | null {
  const candidates = images.filter(
    (img): img is RawImage & { url: string } =>
      !!img.url &&
      imageFormat(img) === 'gif' &&
      !/_static\./i.test(img.url) &&
      (img.frameCount === undefined || img.frameCount > 1),
  );
  if (candidates.length === 0) return null;
  let best = candidates[0];
  let bestScore = -1;
  for (const img of candidates) {
    const scale = imageScale(img);
    let score = 0;
    if (scale === preferredScale) score += 2;
    else if (scale === 1) score += 1;
    if (score > bestScore) {
      best = img;
      bestScore = score;
    }
  }
  return best.url;
}

function mapStops(stops: RawStop[] | undefined): PaintStop[] {
  const out: PaintStop[] = [];
  for (const stop of stops ?? []) {
    const hex = stop?.color?.hex;
    if (hex && typeof stop.at === 'number') out.push({ at: stop.at, color: hex });
  }
  return out;
}

function mapLayer(raw: RawLayer): (PaintLayer & { opacity?: number }) | null {
  const ty = raw.ty;
  if (!ty?.__typename) return null;
  const opacity = typeof raw.opacity === 'number' ? raw.opacity : 1;
  switch (ty.__typename) {
    case 'PaintLayerTypeSingleColor': {
      const color = ty.color?.hex;
      return color ? { type: 'solid', color, opacity } : null;
    }
    case 'PaintLayerTypeLinearGradient': {
      const stops = mapStops(ty.stops);
      return stops.length
        ? { type: 'linear-gradient', angle: ty.angle ?? 0, repeating: !!ty.repeating, stops, opacity }
        : null;
    }
    case 'PaintLayerTypeRadialGradient': {
      const stops = mapStops(ty.stops);
      return stops.length
        ? { type: 'radial-gradient', shape: ty.shape ?? 'CIRCLE', repeating: !!ty.repeating, stops, opacity }
        : null;
    }
    case 'PaintLayerTypeImage': {
      const images = ty.images ?? [];
      const staticUrl = pickStaticImage(images, 1);
      const animated = pickAnimatedGif(images, 1);
      if (!staticUrl) return null;
      return {
        type: 'image',
        images: [staticUrl],
        ...(animated ? { animated } : {}),
        opacity,
      };
    }
    default:
      return null;
  }
}

/** Maps the 7TV v4 GraphQL UserStyle payload to our paint/badge model. */
export function mapSevenTvStyle(style: unknown): CosmeticStyle | null {
  if (!style || typeof style !== 'object') return null;
  const s = style as {
    activePaint?: { data?: { layers?: RawLayer[]; shadows?: Array<{ color?: { hex?: string }; offsetX?: number; offsetY?: number; blur?: number }> } } | null;
    activeBadge?: { name?: string; images?: RawImage[] } | null;
  };

  let paint: NickPaint | null = null;
  const rawLayers = s.activePaint?.data?.layers ?? [];
  const layers = rawLayers.map(mapLayer).filter((l): l is PaintLayer & { opacity?: number } => !!l);
  if (layers.length > 0) {
    const shadows: PaintShadow[] = [];
    for (const sh of s.activePaint?.data?.shadows ?? []) {
      const hex = sh?.color?.hex;
      if (hex) {
        shadows.push({
          color: hex,
          offsetX: sh.offsetX ?? 0,
          offsetY: sh.offsetY ?? 0,
          blur: sh.blur ?? 0,
        });
      }
    }
    paint = { layers, shadows };
  }

  let badge: ChatBadge | null = null;
  const badgeImages = s.activeBadge?.images ?? [];
  const staticUrl = pickStaticImage(badgeImages, 2);
  const animatedUrl = pickAnimatedGif(badgeImages, 2);
  if (staticUrl) {
    badge = {
      alt: s.activeBadge?.name ?? '7TV',
      url: staticUrl,
      ...(animatedUrl ? { animatedUrl } : {}),
    };
  }

  if (!paint && !badge) return null;
  return { paint, badge };
}

/**
 * Resolves 7TV paint/badge cosmetics for chatters.
 * - tabless mode passes the numeric Twitch user id (IRC tag);
 * - tab mode passes the Twitch login from the DOM (data-a-user); the numeric
 *   id is resolved once via Twitch GQL and cached.
 * Results (including failures) are cached and lookups are concurrency-limited.
 */
export class SevenTvCosmeticsService {
  private readonly styleCache = new Map<string, Promise<CosmeticStyle | null>>();
  private readonly loginCache = new Map<string, Promise<CosmeticStyle | null>>();
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly maxConcurrent = 4,
    private readonly maxCacheEntries = 1000,
    private readonly maxQueue = 200,
  ) {}

  private trimCache<K, V>(map: Map<K, V>): void {
    while (map.size > this.maxCacheEntries) {
      const oldest = map.keys().next().value as K | undefined;
      if (oldest === undefined) break;
      map.delete(oldest);
    }
  }

  lookup(twitchUserId: string): Promise<CosmeticStyle | null> {
    if (!twitchUserId) return Promise.resolve(null);
    const hit = this.styleCache.get(twitchUserId);
    if (hit) return hit;
    const promise = this.withSlot(() => this.fetchStyle(twitchUserId)).catch(() => {
      this.styleCache.delete(twitchUserId);
      return null;
    });
    this.styleCache.set(twitchUserId, promise);
    this.trimCache(this.styleCache);
    return promise;
  }

  lookupByLogin(login: string): Promise<CosmeticStyle | null> {
    const key = login.trim().toLowerCase();
    if (!key) return Promise.resolve(null);
    const hit = this.loginCache.get(key);
    if (hit) return hit;
    const promise = this.withSlot(async () => {
      const twitchUserId = await this.resolveTwitchId(key);
      if (!twitchUserId) return null;
      const existing = this.styleCache.get(twitchUserId);
      if (existing) return existing;
      const stylePromise = this.fetchStyle(twitchUserId).catch(() => {
        this.styleCache.delete(twitchUserId);
        return null;
      });
      this.styleCache.set(twitchUserId, stylePromise);
      this.trimCache(this.styleCache);
      return stylePromise;
    }).catch(() => {
      this.loginCache.delete(key);
      return null;
    });
    this.loginCache.set(key, promise);
    this.trimCache(this.loginCache);
    return promise;
  }

  private withSlot<T>(fn: () => Promise<T>): Promise<T> {
    return new Promise<T>((resolve, reject) => {
      const run = () => {
        this.active++;
        fn().then(resolve, reject).finally(() => {
          this.active--;
          const next = this.queue.shift();
          if (next) next();
        });
      };
      if (this.active < this.maxConcurrent) run();
      else if (this.queue.length < this.maxQueue) this.queue.push(run);
      else reject(new Error('7TV cosmetics queue is full'));
    });
  }

  private async resolveTwitchId(login: string): Promise<string | null> {
    const res = await fetchWithTimeout(this.fetchFn, 'https://gql.twitch.tv/gql', {
      method: 'POST',
      headers: {
        'Client-ID': TWITCH_CLIENT_ID,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        query: 'query($login: String!) { user(login: $login) { id } }',
        variables: { login },
      }),
    });
    if (!res.ok) throw new Error(`Twitch GQL HTTP ${res.status}`);
    const json = (await res.json()) as { data?: { user?: { id?: string } | null } };
    return json?.data?.user?.id ?? null;
  }

  private async fetchStyle(twitchUserId: string): Promise<CosmeticStyle | null> {
    const userRes = await fetchWithTimeout(
      this.fetchFn,
      `https://7tv.io/v3/users/twitch/${encodeURIComponent(twitchUserId)}`,
    );
    if (userRes.status === 404) return null;
    if (!userRes.ok) throw new Error(`7TV HTTP ${userRes.status}`);
    const userJson = (await userRes.json()) as {
      user?: { id?: string; style?: { paint_id?: string | null; badge_id?: string | null } };
    };
    const styleIds = userJson?.user?.style;
    const sevenTvUserId = userJson?.user?.id;
    if (!styleIds || !sevenTvUserId || (!styleIds.paint_id && !styleIds.badge_id)) return null;

    const res = await fetchWithTimeout(this.fetchFn, 'https://7tv.io/v4/gql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: STYLE_QUERY, variables: { id: sevenTvUserId } }),
    });
    if (res.status === 404) return null;
    if (!res.ok) throw new Error(`7TV GQL HTTP ${res.status}`);
    const json = (await res.json()) as {
      data?: { users?: { user?: { style?: unknown } | null } | null };
    };
    return mapSevenTvStyle(json?.data?.users?.user?.style);
  }
}
