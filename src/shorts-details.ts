import { configAddChangeListener, configRead } from './config';
import { getPlayerManager, PlayerMode } from './player_api';
import './shorts-details.css';

interface ShortsMeta {
  videoId: string;
  channel: string;
  viewsText: string;
  uploadDateText: string;
  durationText: string;
  fetchedAt: number;
}

const DEFAULT_INNERTUBE_API_KEY = 'AIzaSyAO_FJ2SlqU8Q4STEHLGCilw_Y9_11qcW8';
const WEB_CLIENT_VERSION = '2.20261216.00.00';
const MAX_CACHE_SIZE = 500;
const MAX_CONCURRENT_FETCHES = 3;
const RETRY_COOLDOWN_MS = 60_000;
const YT_VIDEO_ID_IN_THUMB_RE = /\/vi(?:_webp)?\/([a-zA-Z0-9_-]{11})\//;

const metaCache = new Map<string, ShortsMeta>();
const failedAt = new Map<string, number>();
const inFlight = new Map<string, Promise<ShortsMeta | null>>();
const shortVideoIds = new Set<string>();
const thumbUrlToVideoId = new Map<string, string>();

const fetchQueue: {
  videoId: string;
  resolve: (meta: ShortsMeta | null) => void;
}[] = [];
let activeFetches = 0;

let lastPlayingShortId: string | null = null;
let intersectionObserver: IntersectionObserver | null = null;
let domObserver: MutationObserver | null = null;
const pendingElements = new Map<Element, string>();

function isEnabled(): boolean {
  return Boolean(configRead('showShortsDetails'));
}

function getYtCfgValue<T>(key: string): T | undefined {
  const w = window as unknown as {
    ytcfg?: { get?: (k: string) => unknown; d?: () => Record<string, unknown> };
  };
  if (typeof w.ytcfg?.get === 'function') {
    return w.ytcfg.get(key) as T | undefined;
  }
  return w.ytcfg?.d?.()?.[key] as T | undefined;
}

function enableShortsHeaderFlag() {
  if (!isEnabled()) return;
  try {
    const w = window as unknown as {
      ytcfg?: {
        d?: () => Record<string, unknown>;
        set?: (k: string, v: unknown) => void;
      };
    };
    const data = w.ytcfg?.d?.();
    if (data) {
      const flags =
        (data.EXPERIMENT_FLAGS as Record<string, unknown> | undefined) ?? {};
      flags['45849678'] = true;
      data.EXPERIMENT_FLAGS = flags;
    }
  } catch {
    // Ignore if ytcfg is not ready yet
  }
}

export function formatDuration(
  secondsInput: string | number | undefined
): string {
  if (secondsInput === undefined || secondsInput === null) return '';
  const secs = Number(secondsInput);
  if (!Number.isFinite(secs) || secs <= 0) return '';
  const total = Math.round(secs);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  if (h > 0) {
    return `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }
  return `${m}:${String(s).padStart(2, '0')}`;
}

export function formatShortViews(
  viewInput: string | number | undefined,
  includeWord = true
): string {
  if (viewInput === undefined || viewInput === null) return '';
  const raw = String(viewInput).trim();
  if (!raw) return '';

  // Already compact like "1.3M" or "310M views"
  if (/^\d+(?:\.\d+)?\s*[KMBkmb](?:\s*views?)?$/.test(raw)) {
    const cleaned = raw.replace(/\s*views?$/i, '').toUpperCase();
    return includeWord ? `${cleaned} views` : cleaned;
  }

  const numeric = Number(raw.replace(/,/g, '').replace(/\s*views?$/i, ''));
  if (!Number.isFinite(numeric) || numeric < 0) return '';

  let compact: string;
  if (numeric >= 1_000_000_000) {
    compact = `${(numeric / 1_000_000_000).toFixed(1).replace(/\.0$/, '')}B`;
  } else if (numeric >= 1_000_000) {
    compact = `${(numeric / 1_000_000).toFixed(1).replace(/\.0$/, '')}M`;
  } else if (numeric >= 1_000) {
    compact = `${(numeric / 1_000).toFixed(1).replace(/\.0$/, '')}K`;
  } else {
    compact = String(numeric);
  }

  if (!includeWord) return compact;
  return `${compact} ${numeric === 1 ? 'view' : 'views'}`;
}

export function formatRelativeDate(dateInput: string | undefined): string {
  if (!dateInput) return '';
  const trimmed = dateInput.trim();
  if (!trimmed) return '';
  if (/\bago\b/i.test(trimmed)) return trimmed;

  const normalized = trimmed.replace(/^Published on\s+/i, '');
  const ms = Date.parse(normalized);
  if (Number.isNaN(ms)) return normalized;

  const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
  if (diffSec < 60) return 'just now';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 7) return `${days}d ago`;
  const weeks = Math.floor(days / 7);
  if (days < 30) return `${weeks}w ago`;
  const months = Math.floor(days / 30);
  if (days < 365) return `${months}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}

function cacheMeta(meta: ShortsMeta) {
  if (metaCache.size >= MAX_CACHE_SIZE && !metaCache.has(meta.videoId)) {
    const oldest = metaCache.keys().next().value;
    if (oldest !== undefined) metaCache.delete(oldest);
  }
  const existing = metaCache.get(meta.videoId);
  metaCache.set(meta.videoId, {
    videoId: meta.videoId,
    channel: meta.channel || existing?.channel || '',
    viewsText: meta.viewsText || existing?.viewsText || '',
    uploadDateText: meta.uploadDateText || existing?.uploadDateText || '',
    durationText: meta.durationText || existing?.durationText || '',
    fetchedAt: meta.fetchedAt || existing?.fetchedAt || Date.now()
  });
}

function isCompleteMeta(meta: ShortsMeta | undefined): boolean {
  return Boolean(
    meta &&
    meta.channel &&
    meta.viewsText &&
    meta.uploadDateText &&
    meta.durationText
  );
}

function extractText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const obj = node as Record<string, unknown>;
  if (typeof obj.simpleText === 'string') return obj.simpleText;
  if (typeof obj.content === 'string') return obj.content;
  if (Array.isArray(obj.runs)) {
    return obj.runs
      .map((r) =>
        r &&
        typeof r === 'object' &&
        typeof (r as { text?: unknown }).text === 'string'
          ? (r as { text: string }).text
          : ''
      )
      .join('');
  }
  return '';
}

function collectShortsFromBrowsePayload(root: unknown) {
  if (!root || typeof root !== 'object') return;
  const stack: unknown[] = [root];
  const visited = new Set<object>();

  while (stack.length > 0) {
    const cur = stack.pop();
    if (!cur || typeof cur !== 'object') continue;
    if (visited.has(cur)) continue;
    visited.add(cur);

    if (Array.isArray(cur)) {
      for (let i = 0; i < cur.length; i++) {
        stack.push(cur[i]);
      }
      continue;
    }

    const obj = cur as Record<string, unknown>;

    if (obj.tileRenderer && typeof obj.tileRenderer === 'object') {
      const tile = obj.tileRenderer as Record<string, unknown>;
      const onSelect = tile.onSelectCommand as
        | Record<string, unknown>
        | undefined;
      const reelEp = onSelect?.reelWatchEndpoint as
        | { videoId?: string }
        | undefined;
      if (reelEp?.videoId) {
        shortVideoIds.add(reelEp.videoId);
        const header = tile.header as Record<string, unknown> | undefined;
        const thRenderer = header?.tileHeaderRenderer as
          | { thumbnail?: { thumbnails?: { url?: string }[] } }
          | undefined;
        const thumbs = thRenderer?.thumbnail?.thumbnails;
        if (Array.isArray(thumbs)) {
          for (const t of thumbs) {
            if (t?.url) thumbUrlToVideoId.set(t.url, reelEp.videoId);
          }
        }
      }
    }

    if (obj.lockupViewModel && typeof obj.lockupViewModel === 'object') {
      const lockup = obj.lockupViewModel as Record<string, unknown>;
      const rc = lockup.rendererContext as Record<string, unknown> | undefined;
      const cc = rc?.commandContext as Record<string, unknown> | undefined;
      const onTap = cc?.onTap as Record<string, unknown> | undefined;
      const cmd = onTap?.innertubeCommand as
        | Record<string, unknown>
        | undefined;
      const reelEp = cmd?.reelWatchEndpoint as { videoId?: string } | undefined;
      const videoId =
        reelEp?.videoId ??
        (lockup.contentType === 'LOCKUP_CONTENT_TYPE_SHORT' &&
        typeof lockup.contentId === 'string'
          ? lockup.contentId
          : undefined);

      if (videoId) {
        shortVideoIds.add(videoId);
        const ci = lockup.contentImage as Record<string, unknown> | undefined;
        const tvm = ci?.thumbnailViewModel as
          | { image?: { sources?: { url?: string }[] } }
          | undefined;
        const sources = tvm?.image?.sources;
        if (Array.isArray(sources)) {
          for (const s of sources) {
            if (s?.url) thumbUrlToVideoId.set(s.url, videoId);
          }
        }

        const onLongPress = cc?.onLongPress as
          | Record<string, unknown>
          | undefined;
        const lpCmd = onLongPress?.innertubeCommand as
          | Record<string, unknown>
          | undefined;
        const menu = lpCmd?.showMenuCommand as
          | { subtitle?: unknown }
          | undefined;
        const channelFromMenu = extractText(menu?.subtitle).trim();
        if (channelFromMenu && !metaCache.has(videoId)) {
          cacheMeta({
            videoId,
            channel: channelFromMenu,
            viewsText: '',
            uploadDateText: '',
            durationText: '',
            fetchedAt: 0
          });
        }
      }
    }

    for (const key of Object.keys(obj)) {
      const val = obj[key];
      if (val && typeof val === 'object') {
        stack.push(val);
      }
    }
  }
}

function handleReelItemWatchPayload(res: Record<string, unknown>) {
  const overlay = res.overlay as Record<string, unknown> | undefined;
  const rpor = overlay?.reelPlayerOverlayRenderer as
    | Record<string, unknown>
    | undefined;
  const rphsr = rpor?.reelPlayerHeaderSupportedRenderers as
    | Record<string, unknown>
    | undefined;
  const hdr = rphsr?.reelPlayerHeaderRenderer as
    | Record<string, unknown>
    | undefined;
  if (!hdr) return;

  const pr = res.playerResponse as
    | {
        videoDetails?: {
          videoId?: string;
          lengthSeconds?: string;
          author?: string;
        };
      }
    | undefined;
  const videoId = pr?.videoDetails?.videoId ?? '';
  if (videoId) {
    shortVideoIds.add(videoId);
    lastPlayingShortId = videoId;
  }

  let descChannel = '';
  let descViews = '';
  let descDate = '';
  const panels = res.engagementPanels;
  if (Array.isArray(panels)) {
    for (const p of panels) {
      const eps = (p as Record<string, unknown>)
        ?.engagementPanelSectionListRenderer as
        | Record<string, unknown>
        | undefined;
      const tag = (eps?.identifier as { tag?: string } | undefined)?.tag;
      if (tag === 'video-description-ep-identifier') {
        const sdcr = (eps?.content as Record<string, unknown> | undefined)
          ?.structuredDescriptionContentRenderer as
          | { items?: Record<string, unknown>[] }
          | undefined;
        const vdhr = sdcr?.items?.[0]?.videoDescriptionHeaderRenderer as
          | Record<string, unknown>
          | undefined;
        if (vdhr) {
          descChannel = extractText(vdhr.channel).trim();
          descViews = extractText(vdhr.views).trim();
          descDate = extractText(vdhr.publishDate).trim();
        }
        break;
      }
    }
  }

  const channel =
    extractText(hdr.channelTitleText).trim() ||
    descChannel ||
    pr?.videoDetails?.author ||
    '';
  const viewsText = formatShortViews(descViews) || '';
  const rawTimestamp = extractText(hdr.timestampText).trim();
  const uploadDateText = rawTimestamp || formatRelativeDate(descDate);
  const durationText = formatDuration(pr?.videoDetails?.lengthSeconds);

  if (videoId) {
    cacheMeta({
      videoId,
      channel,
      viewsText,
      uploadDateText,
      durationText,
      fetchedAt: Date.now()
    });
  }

  if (isEnabled()) {
    enableShortsHeaderFlag();
    if (viewsText && !hdr.viewCountText) {
      hdr.viewCountText = { simpleText: viewsText };
    }
    if (durationText) {
      const baseTime = rawTimestamp || uploadDateText;
      const combined = baseTime
        ? `${baseTime} \u2022 ${durationText}`
        : durationText;
      hdr.timestampText = { simpleText: combined };
    } else if (!hdr.timestampText && uploadDateText) {
      hdr.timestampText = { simpleText: uploadDateText };
    }
  }

  queueMicrotask(() => {
    refreshPlayingShortsHeader();
  });
}

const origParse = JSON.parse;
JSON.parse = function (
  text: string,
  reviver?: Parameters<typeof JSON.parse>[1]
) {
  const res = origParse.call(this, text, reviver) as unknown;
  if (!isEnabled() || !res || typeof res !== 'object') return res;

  try {
    const obj = res as Record<string, unknown>;
    if (
      obj.overlay &&
      typeof obj.overlay === 'object' &&
      'reelPlayerOverlayRenderer' in obj.overlay
    ) {
      handleReelItemWatchPayload(obj);
    } else if (
      'contents' in obj ||
      'continuationContents' in obj ||
      'onResponseReceivedActions' in obj
    ) {
      collectShortsFromBrowsePayload(obj);
    }
  } catch (err) {
    console.warn('[shorts-details] JSON.parse inspection error:', err);
  }

  return res;
};

function pumpFetchQueue() {
  while (activeFetches < MAX_CONCURRENT_FETCHES && fetchQueue.length > 0) {
    const job = fetchQueue.shift()!;
    activeFetches++;
    doFetchShortMeta(job.videoId)
      .then((meta) => job.resolve(meta))
      .catch(() => job.resolve(null))
      .finally(() => {
        activeFetches--;
        pumpFetchQueue();
      });
  }
}

async function doFetchShortMeta(videoId: string): Promise<ShortsMeta | null> {
  const apiKey =
    getYtCfgValue<string>('INNERTUBE_API_KEY') ?? DEFAULT_INNERTUBE_API_KEY;
  const hl = getYtCfgValue<string>('HL') ?? 'en';
  const gl = getYtCfgValue<string>('GL') ?? 'US';

  try {
    const resp = await fetch(
      `https://www.youtube.com/youtubei/v1/player?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        credentials: 'omit',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          context: {
            client: {
              clientName: 'WEB',
              clientVersion: WEB_CLIENT_VERSION,
              hl,
              gl
            }
          },
          videoId
        })
      }
    );
    if (!resp.ok) {
      failedAt.set(videoId, Date.now());
      return null;
    }

    const data = (await resp.json()) as {
      videoDetails?: {
        author?: string;
        lengthSeconds?: string;
        viewCount?: string;
      };
      microformat?: {
        playerMicroformatRenderer?: {
          publishDate?: string;
          uploadDate?: string;
          ownerChannelName?: string;
          viewCount?: string;
          lengthSeconds?: string;
        };
      };
    };

    const vd = data.videoDetails;
    const mf = data.microformat?.playerMicroformatRenderer;

    const channel = (vd?.author || mf?.ownerChannelName || '').trim();
    const viewsText = formatShortViews(vd?.viewCount || mf?.viewCount);
    const uploadDateText = formatRelativeDate(
      mf?.publishDate || mf?.uploadDate
    );
    const durationText = formatDuration(vd?.lengthSeconds || mf?.lengthSeconds);

    if (!channel && !viewsText && !uploadDateText && !durationText) {
      failedAt.set(videoId, Date.now());
      return null;
    }

    const meta: ShortsMeta = {
      videoId,
      channel,
      viewsText,
      uploadDateText,
      durationText,
      fetchedAt: Date.now()
    };
    cacheMeta(meta);
    return metaCache.get(videoId) ?? meta;
  } catch {
    failedAt.set(videoId, Date.now());
    return null;
  }
}

function fetchShortMeta(videoId: string): Promise<ShortsMeta | null> {
  const cached = metaCache.get(videoId);
  if (isCompleteMeta(cached)) {
    return Promise.resolve(cached!);
  }
  const lastFail = failedAt.get(videoId);
  if (lastFail !== undefined && Date.now() - lastFail < RETRY_COOLDOWN_MS) {
    return Promise.resolve(cached ?? null);
  }
  const pending = inFlight.get(videoId);
  if (pending) return pending;

  const promise = new Promise<ShortsMeta | null>((resolve) => {
    fetchQueue.push({ videoId, resolve });
    pumpFetchQueue();
  }).finally(() => {
    inFlight.delete(videoId);
  });

  inFlight.set(videoId, promise);
  return promise;
}

function extractVideoIdFromTile(tile: Element): string | null {
  const thumbs = tile.querySelectorAll('ytlr-thumbnail-details');
  for (const th of thumbs) {
    if (!(th instanceof HTMLElement)) continue;
    const bg = th.style.backgroundImage;
    if (!bg) continue;
    const m = bg.match(YT_VIDEO_ID_IN_THUMB_RE);
    if (m?.[1]) return m[1];
    const urlMatch = bg.match(/url\(["']?([^"')]+)["']?\)/);
    if (urlMatch?.[1]) {
      const mapped = thumbUrlToVideoId.get(urlMatch[1]);
      if (mapped) return mapped;
    }
  }

  const imgs = tile.querySelectorAll('img');
  for (const img of imgs) {
    const src = img.getAttribute('src') ?? '';
    const m = src.match(YT_VIDEO_ID_IN_THUMB_RE);
    if (m?.[1]) return m[1];
    const mapped = thumbUrlToVideoId.get(src);
    if (mapped) return mapped;
  }

  return null;
}

function isTileShort(tile: Element, videoId: string): boolean {
  if (tile.tagName === 'YTLR-TILE-RENDERER') {
    if (tile.querySelector('ytlr-tile-metadata-renderer.GN85id')) return true;
    if (shortVideoIds.has(videoId)) {
      const hasNativeDuration =
        tile.querySelector('ytlr-thumbnail-overlay-time-status-renderer') !==
        null;
      const hasNativeLines = tile.querySelector('.Dc2Zic') !== null;
      return !hasNativeDuration || !hasNativeLines;
    }
    return false;
  }

  if (tile.tagName === 'YT-LOCKUP-VIEW-MODEL') {
    if (tile.classList.contains('XcYT7b')) return true;
    if (shortVideoIds.has(videoId)) return true;
    return false;
  }

  return false;
}

function clearTileInjections(tile: Element) {
  tile.querySelectorAll('.ytaf-shorts-duration').forEach((el) => el.remove());
  tile.querySelectorAll('.ytaf-shorts-tile-meta').forEach((el) => el.remove());
  tile.querySelectorAll('.ytaf-shorts-has-meta').forEach((el) => {
    el.classList.remove('ytaf-shorts-has-meta');
    el.removeAttribute('data-ytaf-short-meta');
  });
  tile.querySelectorAll('[data-ytaf-short-meta]').forEach((el) => {
    el.removeAttribute('data-ytaf-short-meta');
  });
  tile.classList.remove('ytaf-shorts-lockup');
  tile.removeAttribute('data-ytaf-short-lockup');
}

function applyDurationBadge(
  container: Element,
  durationText: string,
  topPosition = false
) {
  let badge = container.querySelector<HTMLElement>('.ytaf-shorts-duration');
  if (!durationText) {
    badge?.remove();
    return;
  }
  if (!badge) {
    badge = document.createElement('div');
    badge.className = 'ytaf-shorts-duration';
    container.appendChild(badge);
  }
  badge.classList.toggle('ytaf-shorts-duration-top', topPosition);
  if (badge.textContent !== durationText) {
    badge.textContent = durationText;
  }
}

function ensureMetaBlock(
  parent: Element,
  meta: ShortsMeta,
  insertAfter?: Element | null
) {
  let block = parent.querySelector<HTMLElement>('.ytaf-shorts-tile-meta');
  if (!block) {
    block = document.createElement('div');
    block.className = 'ytaf-shorts-tile-meta';
    const ch = document.createElement('div');
    ch.className = 'ytaf-shorts-meta-channel';
    const stats = document.createElement('div');
    stats.className = 'ytaf-shorts-meta-stats';
    block.appendChild(ch);
    block.appendChild(stats);
    if (insertAfter && insertAfter.parentElement === parent) {
      insertAfter.insertAdjacentElement('afterend', block);
    } else {
      parent.appendChild(block);
    }
  }

  const chEl = block.querySelector<HTMLElement>('.ytaf-shorts-meta-channel');
  const statsEl = block.querySelector<HTMLElement>('.ytaf-shorts-meta-stats');
  if (chEl && chEl.textContent !== meta.channel) {
    chEl.textContent = meta.channel;
  }
  const statsLine = [meta.viewsText, meta.uploadDateText]
    .filter(Boolean)
    .join(' \u2022 ');
  if (statsEl && statsEl.textContent !== statsLine) {
    statsEl.textContent = statsLine;
  }
}

function renderShortsTileMeta(
  tile: Element,
  videoId: string,
  meta: ShortsMeta
) {
  if (!isEnabled()) return;
  if ((tile as HTMLElement).dataset.ytafVid !== videoId) return;

  if (tile.tagName === 'YTLR-TILE-RENDERER') {
    const header = tile.querySelector('ytlr-tile-header-renderer');
    if (
      header &&
      !header.querySelector('ytlr-thumbnail-overlay-time-status-renderer')
    ) {
      const hasOverlayMeta = tile.querySelector('.ezNe6d, .V4tcud') !== null;
      applyDurationBadge(header, meta.durationText, hasOverlayMeta);
    }

    const metaRenderer = tile.querySelector('ytlr-tile-metadata-renderer');
    if (metaRenderer && !metaRenderer.querySelector('.Dc2Zic')) {
      if (!metaRenderer.classList.contains('ytaf-shorts-has-meta')) {
        metaRenderer.classList.add('ytaf-shorts-has-meta');
      }
      if (metaRenderer.getAttribute('data-ytaf-short-meta') !== '1') {
        metaRenderer.setAttribute('data-ytaf-short-meta', '1');
      }
      const titleRow = metaRenderer.querySelector('[idomkey="RRJiYc"]');
      ensureMetaBlock(metaRenderer, meta, titleRow);
    }
    return;
  }

  if (tile.tagName === 'YT-LOCKUP-VIEW-MODEL') {
    const thumbHost =
      tile.querySelector('yt-thumbnail-view-model') ??
      tile.querySelector('yt-composite-image-view-model') ??
      tile.querySelector('ytlr-thumbnail-details')?.parentElement;

    if (thumbHost) {
      // Only add duration if no native badge with digits already exists
      const badges = thumbHost.querySelectorAll(
        'yt-thumbnail-badge-view-model'
      );
      let hasDurationBadge = false;
      for (const b of badges) {
        if (/\d:\d{2}/.test(b.textContent ?? '')) {
          hasDurationBadge = true;
          break;
        }
      }
      if (!hasDurationBadge) {
        if (
          thumbHost instanceof HTMLElement &&
          getComputedStyle(thumbHost).position === 'static'
        ) {
          thumbHost.style.position = 'relative';
        }
        applyDurationBadge(thumbHost, meta.durationText);
      }
    }

    const contentMeta = tile.querySelector('yt-content-metadata-view-model');
    if (contentMeta) {
      // Check if native metadata rows already have content (excluding our own element)
      let nativeText = '';
      for (const child of contentMeta.children) {
        if (!child.classList.contains('ytaf-shorts-tile-meta')) {
          nativeText += child.textContent ?? '';
        }
      }
      if (!nativeText.trim()) {
        if (!tile.classList.contains('ytaf-shorts-lockup')) {
          tile.classList.add('ytaf-shorts-lockup');
        }
        if (tile.getAttribute('data-ytaf-short-lockup') !== '1') {
          tile.setAttribute('data-ytaf-short-lockup', '1');
        }
        ensureMetaBlock(contentMeta, meta);
      }
    }
  }
}

function scheduleFetchForTile(tile: Element, videoId: string) {
  const cached = metaCache.get(videoId);
  if (cached) {
    renderShortsTileMeta(tile, videoId, cached);
    if (isCompleteMeta(cached)) return;
  }

  if (intersectionObserver) {
    pendingElements.set(tile, videoId);
    intersectionObserver.observe(tile);
  } else {
    fetchShortMeta(videoId).then((meta) => {
      if (meta) renderShortsTileMeta(tile, videoId, meta);
    });
  }
}

function processTile(tile: Element) {
  if (!isEnabled()) return;
  // Do not run on tiles inside the playing shorts pager
  if (tile.closest('ytlr-shorts-page')) return;

  const prevVid = (tile as HTMLElement).dataset.ytafVid;
  let videoId = extractVideoIdFromTile(tile);

  // If Incremental DOM temporarily clears thumbnail during focus/preview, keep prevVid
  // unless the tile has been recycled into a non-Short tile (e.g. native .Dc2Zic lines).
  if (!videoId) {
    if (prevVid && tile.querySelector('.Dc2Zic') === null) {
      videoId = prevVid;
    } else {
      if (prevVid) {
        delete (tile as HTMLElement).dataset.ytafVid;
        clearTileInjections(tile);
      }
      return;
    }
  }

  if (!isTileShort(tile, videoId)) {
    if (prevVid) {
      delete (tile as HTMLElement).dataset.ytafVid;
      clearTileInjections(tile);
    }
    return;
  }

  if (prevVid !== videoId) {
    (tile as HTMLElement).dataset.ytafVid = videoId;
    clearTileInjections(tile);
  }

  scheduleFetchForTile(tile, videoId);
}

function scanAllTiles(root: ParentNode = document) {
  if (!isEnabled()) return;
  const tiles = root.querySelectorAll(
    'ytlr-tile-renderer, yt-lockup-view-model'
  );
  for (const tile of tiles) {
    processTile(tile);
  }
}

function getPlayingShortVideoId(): string | null {
  const page = document.querySelector('ytlr-shorts-page');
  if (!page || page.classList.contains('zylon-hidden')) return null;

  if (lastPlayingShortId) return lastPlayingShortId;

  const thumbs = page.querySelectorAll('ytlr-thumbnail-details');
  for (const th of thumbs) {
    if (!(th instanceof HTMLElement)) continue;
    const m = th.style.backgroundImage.match(YT_VIDEO_ID_IN_THUMB_RE);
    if (m?.[1]) return m[1];
  }
  return null;
}

function refreshPlayingShortsHeader() {
  if (!isEnabled()) return;
  const page = document.querySelector('ytlr-shorts-page');
  if (!page || page.classList.contains('zylon-hidden')) return;

  const header = page.querySelector('ytlr-reel-player-header-renderer');
  if (!header) return;

  const videoId = getPlayingShortVideoId();
  const cached = videoId ? metaCache.get(videoId) : undefined;

  const videoEl = document.querySelector('video');
  const domDuration =
    videoEl && Number.isFinite(videoEl.duration) && videoEl.duration > 0
      ? formatDuration(videoEl.duration)
      : '';

  if (videoId && (!cached || !isCompleteMeta(cached))) {
    fetchShortMeta(videoId).then((meta) => {
      if (meta) refreshPlayingShortsHeader();
    });
  }

  const durationText = cached?.durationText || domDuration;
  const viewsText = cached?.viewsText || '';
  const uploadDateText = cached?.uploadDateText || '';

  // Check if native uIAx4d (viewCount + uploadDate) was rendered by YouTube TV
  const nativeMetaRow = header.querySelector<HTMLElement>('[idomkey="uIAx4d"]');
  const fallbackRow = header.querySelector<HTMLElement>(
    '.ytaf-shorts-player-meta'
  );

  if (nativeMetaRow) {
    fallbackRow?.remove();
    if (durationText) {
      const uploadEl = nativeMetaRow.querySelector<HTMLElement>(
        '[idomkey="uploadDate"]'
      );
      if (uploadEl && !uploadEl.textContent?.includes(durationText)) {
        const durSpan = nativeMetaRow.querySelector<HTMLElement>(
          '.ytaf-shorts-player-duration'
        );
        if (!durSpan) {
          const span = document.createElement('span');
          span.className = 'ytaf-shorts-player-duration';
          span.textContent = ` \u2022 ${durationText}`;
          nativeMetaRow.appendChild(span);
        } else if (durSpan.textContent !== ` \u2022 ${durationText}`) {
          durSpan.textContent = ` \u2022 ${durationText}`;
        }
      }
    }
    return;
  }

  // Fallback: render views, upload date & duration inside MV7Ztb right below title
  const parts = [viewsText, uploadDateText, durationText].filter(Boolean);
  if (parts.length === 0) {
    fallbackRow?.remove();
    return;
  }

  const card = header.querySelector('[idomkey="MV7Ztb"]') ?? header;
  const titleEl = card.querySelector('[idomkey="RubhUe"]');
  let row = fallbackRow;
  if (!row) {
    row = document.createElement('div');
    row.className = 'ytaf-shorts-player-meta';
    if (titleEl && titleEl.parentElement === card) {
      titleEl.insertAdjacentElement('afterend', row);
    } else {
      card.appendChild(row);
    }
  }
  const text = parts.join(' \u2022 ');
  if (row.textContent !== text) {
    row.textContent = text;
  }
}

function teardownDomEnhancements() {
  domObserver?.disconnect();
  domObserver = null;
  intersectionObserver?.disconnect();
  intersectionObserver = null;
  pendingElements.clear();

  document
    .querySelectorAll('ytlr-tile-renderer, yt-lockup-view-model')
    .forEach((tile) => {
      delete (tile as HTMLElement).dataset.ytafVid;
      clearTileInjections(tile);
    });
  document
    .querySelectorAll('.ytaf-shorts-player-meta, .ytaf-shorts-player-duration')
    .forEach((el) => el.remove());
}

function startObservers() {
  if (domObserver) return;

  enableShortsHeaderFlag();

  if (typeof IntersectionObserver !== 'undefined') {
    intersectionObserver = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          if (!entry.isIntersecting) continue;
          const tile = entry.target;
          const videoId = pendingElements.get(tile);
          intersectionObserver?.unobserve(tile);
          pendingElements.delete(tile);
          if (!videoId) continue;
          fetchShortMeta(videoId).then((meta) => {
            if (meta) renderShortsTileMeta(tile, videoId, meta);
          });
        }
      },
      { rootMargin: '250px' }
    );
  }

  const dirtyTiles = new Set<Element>();
  let flushScheduled = false;

  const flushDirtyTiles = () => {
    flushScheduled = false;
    if (!isEnabled()) {
      dirtyTiles.clear();
      return;
    }
    const batch = Array.from(dirtyTiles);
    dirtyTiles.clear();
    for (const tile of batch) {
      if (tile.isConnected) {
        processTile(tile);
      }
    }
  };

  const enqueueTile = (tile: Element | null) => {
    if (!tile) return;
    dirtyTiles.add(tile);
    if (!flushScheduled) {
      flushScheduled = true;
      queueMicrotask(flushDirtyTiles);
    }
  };

  const isOwnInjectedNode = (node: Node): boolean =>
    node instanceof Element &&
    (node.classList.contains('ytaf-shorts-duration') ||
      node.classList.contains('ytaf-shorts-tile-meta') ||
      node.closest('.ytaf-shorts-tile-meta, .ytaf-shorts-duration') !== null);

  domObserver = new MutationObserver((mutations) => {
    if (!isEnabled()) return;
    let shouldRefreshPlayer = false;

    for (const mut of mutations) {
      if (mut.type === 'attributes') {
        const target = mut.target;
        if (!(target instanceof Element)) continue;
        if (isOwnInjectedNode(target)) continue;

        const tile = target.closest('ytlr-tile-renderer, yt-lockup-view-model');
        if (tile) {
          enqueueTile(tile);
        } else if (
          target.tagName === 'YTLR-SHORTS-PAGE' ||
          target.closest('ytlr-reel-player-header-renderer')
        ) {
          shouldRefreshPlayer = true;
        }
      } else if (mut.type === 'childList') {
        const mutTargetTile =
          mut.target instanceof Element
            ? mut.target.closest('ytlr-tile-renderer, yt-lockup-view-model')
            : null;

        for (const node of mut.addedNodes) {
          if (!(node instanceof Element)) continue;
          if (isOwnInjectedNode(node)) continue;
          if (
            node.tagName === 'YTLR-TILE-RENDERER' ||
            node.tagName === 'YT-LOCKUP-VIEW-MODEL'
          ) {
            enqueueTile(node);
          } else {
            if (mutTargetTile) {
              enqueueTile(mutTargetTile);
            }
            const nested = node.querySelectorAll(
              'ytlr-tile-renderer, yt-lockup-view-model'
            );
            for (const tile of nested) enqueueTile(tile);
          }
          if (
            node.tagName === 'YTLR-REEL-PLAYER-HEADER-RENDERER' ||
            node.closest('ytlr-reel-player-header-renderer') ||
            node.querySelector('ytlr-reel-player-header-renderer')
          ) {
            shouldRefreshPlayer = true;
          }
        }

        // Incremental DOM removes our injected nodes when focus changes; restore them.
        if (mutTargetTile && mut.removedNodes.length > 0) {
          enqueueTile(mutTargetTile);
        }
      }
    }

    if (shouldRefreshPlayer) {
      refreshPlayingShortsHeader();
    }
  });

  domObserver.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['style', 'class', 'src']
  });

  scanAllTiles();
  refreshPlayingShortsHeader();
}

// Track Shorts playback changes via PlayerManager
getPlayerManager()
  .then((pm) => {
    pm.addEventListener('newVideo', () => {
      if (pm.playerMode === PlayerMode.SHORTS && pm.currentVideoID) {
        lastPlayingShortId = pm.currentVideoID;
        shortVideoIds.add(pm.currentVideoID);
        refreshPlayingShortsHeader();
      }
    });
    pm.addEventListener('playbackStart', () => {
      if (pm.playerMode === PlayerMode.SHORTS) {
        if (pm.currentVideoID) {
          lastPlayingShortId = pm.currentVideoID;
        }
        refreshPlayingShortsHeader();
      }
    });
    const videoEl = document.querySelector('video');
    videoEl?.addEventListener('durationchange', () => {
      if (pm.playerMode === PlayerMode.SHORTS) {
        refreshPlayingShortsHeader();
      }
    });
  })
  .catch(() => {
    // PlayerManager unavailable
  });

if (isEnabled()) {
  startObservers();
}

configAddChangeListener('showShortsDetails', (evt) => {
  const enabled = Boolean(
    (evt as CustomEvent<{ newValue: boolean }>).detail.newValue
  );
  if (enabled) {
    startObservers();
  } else {
    teardownDomEnhancements();
  }
});
