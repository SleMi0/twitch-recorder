import type { ChatBadge, NickPaint, PaintLayer, PaintShadow, PaintStop } from '../shared/types';

const STYLE_QUERY =
  'query($id: Id!) { users { user(id: $id) { style { activeBadge { name images { url } } activePaint { name data { ' +
  'shadows { color { hex } offsetX offsetY blur } ' +
  'layers { opacity ty { __typename ' +
  '... on PaintLayerTypeSingleColor { color { hex } } ' +
  '... on PaintLayerTypeLinearGradient { angle repeating stops { at color { hex } } } ' +
  '... on PaintLayerTypeRadialGradient { shape repeating stops { at color { hex } } } ' +
  '... on PaintLayerTypeImage { images { url } } ' +
  '} } } } } } } }';

export interface CosmeticStyle {
  paint: NickPaint | null;
  badge: ChatBadge | null;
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
    images?: Array<{ url?: string }>;
  };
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
      const images = (ty.images ?? []).map((i) => i.url).filter((u): u is string => !!u);
      return images.length ? { type: 'image', images, opacity } : null;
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
    activeBadge?: { name?: string; images?: Array<{ url?: string }> } | null;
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
  const images = (s.activeBadge?.images ?? []).map((i) => i.url).filter((u): u is string => !!u);
  if (images.length > 0) {
    const preferred =
      images.find((u) => u.includes('/2x.webp')) ??
      images.find((u) => u.includes('/2x.png')) ??
      images.find((u) => u.includes('/3x.webp')) ??
      images[0];
    badge = { alt: s.activeBadge?.name ?? '7TV', url: preferred };
  }

  if (!paint && !badge) return null;
  return { paint, badge };
}

/**
 * Resolves 7TV paint/badge cosmetics for IRC chatters by Twitch user id.
 * Results (including "no style" / failures) are cached and lookups are
 * concurrency-limited so busy chats do not flood 7TV.
 */
export class SevenTvCosmeticsService {
  private readonly cache = new Map<string, Promise<CosmeticStyle | null>>();
  private active = 0;
  private readonly queue: Array<() => void> = [];

  constructor(
    private readonly fetchFn: typeof fetch = fetch,
    private readonly maxConcurrent = 4,
  ) {}

  lookup(twitchUserId: string): Promise<CosmeticStyle | null> {
    if (!twitchUserId) return Promise.resolve(null);
    const hit = this.cache.get(twitchUserId);
    if (hit) return hit;
    const promise = this.withSlot(() => this.fetchStyle(twitchUserId))
      .catch(() => null);
    this.cache.set(twitchUserId, promise);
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
      else this.queue.push(run);
    });
  }

  private async fetchStyle(twitchUserId: string): Promise<CosmeticStyle | null> {
    const userRes = await this.fetchFn(
      `https://7tv.io/v3/users/twitch/${encodeURIComponent(twitchUserId)}`,
    );
    if (!userRes.ok) return null;
    const userJson = (await userRes.json()) as {
      user?: { id?: string; style?: { paint_id?: string | null; badge_id?: string | null } };
    };
    const styleIds = userJson?.user?.style;
    const sevenTvUserId = userJson?.user?.id;
    if (!styleIds || !sevenTvUserId || (!styleIds.paint_id && !styleIds.badge_id)) return null;

    const res = await this.fetchFn('https://7tv.io/v4/gql', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ query: STYLE_QUERY, variables: { id: sevenTvUserId } }),
    });
    if (!res.ok) return null;
    const json = (await res.json()) as {
      data?: { users?: { user?: { style?: unknown } | null } | null };
    };
    return mapSevenTvStyle(json?.data?.users?.user?.style);
  }
}
