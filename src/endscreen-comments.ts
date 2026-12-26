import { ResolveCommandRegistry, type ResolveCommandPayload } from './app_api';
import { configAddChangeListener, configRead } from './config';
import { getPlayerManager, PlayerMode } from './player_api';
import './endscreen-comments.css';

interface VideoEndscreenInfo {
  hasComments: boolean;
  countText: string;
  commentsCommand: ResolveCommandPayload;
  channelCommand: ResolveCommandPayload | null;
}

type ActionButtonKind = 'comments' | 'channel';

const DEFAULT_OPEN_COMMENTS_CMD: ResolveCommandPayload = {
  changeEngagementPanelVisibilityAction: {
    targetId: 'comment-item-section',
    visibility: 'ENGAGEMENT_PANEL_VISIBILITY_EXPANDED'
  }
};

const MAX_TRACKED_VIDEOS = 100;
const videoInfoMap = new Map<string, VideoEndscreenInfo>();

let currentWatchVideoId: string | null = null;
let containerEl: HTMLDivElement | null = null;
let commentsBtnEl: HTMLButtonElement | null = null;
let channelBtnEl: HTMLButtonElement | null = null;
let focusedButton: ActionButtonKind | null = null;
let enteredFrom: 'replay' | 'autoplay' | 'pointer' = 'autoplay';
let isSyntheticKey = false;
let registry: ResolveCommandRegistry | null = null;
let domObserver: MutationObserver | null = null;

function isFeatureEnabled(): boolean {
  return Boolean(configRead('endscreenCommentsButton'));
}

function extractRunsText(node: unknown): string {
  if (!node || typeof node !== 'object') return '';
  const obj = node as Record<string, unknown>;
  if (typeof obj.simpleText === 'string') return obj.simpleText;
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

function extractChannelIdFromPanels(panels: unknown[]): string {
  for (const p of panels) {
    const eps = (p as Record<string, unknown>)
      ?.engagementPanelSectionListRenderer as
      | Record<string, unknown>
      | undefined;
    if (!eps) continue;
    const tag =
      (eps.panelIdentifier as string | undefined) ??
      (eps.identifier as { tag?: string } | undefined)?.tag ??
      '';
    if (tag.startsWith('channel-actions-panel-')) {
      return tag.slice('channel-actions-panel-'.length);
    }
    if (tag === 'video-description-ep-identifier') {
      const items = (
        (eps.content as Record<string, unknown> | undefined)
          ?.structuredDescriptionContentRenderer as
          | { items?: Record<string, unknown>[] }
          | undefined
      )?.items;
      if (Array.isArray(items)) {
        for (const item of items) {
          const chSection = item?.videoDescriptionChannelSectionRenderer as
            | Record<string, unknown>
            | undefined;
          const vor = (
            chSection?.channel as {
              videoOwnerRenderer?: Record<string, unknown>;
            }
          )?.videoOwnerRenderer;
          const navBrowseId = (
            vor?.navigationEndpoint as
              | { browseEndpoint?: { browseId?: string } }
              | undefined
          )?.browseEndpoint?.browseId;
          if (navBrowseId) return navBrowseId;
          const subChannelId = (
            vor?.subscribeButton as
              | { subscribeButtonRenderer?: { channelId?: string } }
              | undefined
          )?.subscribeButtonRenderer?.channelId;
          if (subChannelId) return subChannelId;
        }
      }
    }
  }
  return '';
}

function inspectNextResponse(obj: Record<string, unknown>) {
  const panels = obj.engagementPanels;
  if (!Array.isArray(panels)) return;

  const currentEp = obj.currentVideoEndpoint as
    | { watchEndpoint?: { videoId?: string } }
    | undefined;
  let videoId = currentEp?.watchEndpoint?.videoId ?? '';
  let channelId = '';

  const sc = obj.contents as
    | {
        singleColumnWatchNextResults?: {
          results?: {
            results?: {
              contents?: {
                itemSectionRenderer?: {
                  contents?: {
                    videoMetadataRenderer?: {
                      videoId?: string;
                      owner?: {
                        videoOwnerRenderer?: {
                          navigationEndpoint?: {
                            browseEndpoint?: { browseId?: string };
                          };
                          subscribeButton?: {
                            subscribeButtonRenderer?: { channelId?: string };
                          };
                        };
                      };
                    };
                  }[];
                };
              }[];
            };
          };
        };
      }
    | undefined;
  const items = sc?.singleColumnWatchNextResults?.results?.results?.contents;
  if (Array.isArray(items)) {
    for (const item of items) {
      const vmr =
        item?.itemSectionRenderer?.contents?.[0]?.videoMetadataRenderer;
      if (vmr?.videoId && !videoId) {
        videoId = vmr.videoId;
      }
      const vor = vmr?.owner?.videoOwnerRenderer;
      if (vor && !channelId) {
        channelId =
          vor.navigationEndpoint?.browseEndpoint?.browseId ??
          vor.subscribeButton?.subscribeButtonRenderer?.channelId ??
          '';
      }
    }
  }

  if (!videoId) return;

  if (!channelId) {
    channelId = extractChannelIdFromPanels(panels);
  }

  let hasComments = false;
  let countText = '';
  for (const p of panels) {
    const eps = (p as Record<string, unknown>)
      ?.engagementPanelSectionListRenderer as
      | Record<string, unknown>
      | undefined;
    if (!eps) continue;
    const id =
      (eps.panelIdentifier as string | undefined) ??
      (eps.identifier as { tag?: string } | undefined)?.tag;
    if (id === 'comment-item-section') {
      hasComments = true;
      const hdr = (eps.header as Record<string, unknown> | undefined)
        ?.engagementPanelTitleHeaderRenderer as
        | Record<string, unknown>
        | undefined;
      countText = extractRunsText(hdr?.contextualInfo).trim();
      break;
    }
  }

  let commentsCommand: ResolveCommandPayload = DEFAULT_OPEN_COMMENTS_CMD;
  let fallbackChannelCmd: ResolveCommandPayload | null = null;
  const tc = (obj.transportControls as Record<string, unknown> | undefined)
    ?.transportControlsRenderer as
    | { buttons?: Record<string, unknown>[] }
    | undefined;
  if (Array.isArray(tc?.buttons)) {
    for (const btn of tc.buttons) {
      if (btn?.type === 'TRANSPORT_CONTROLS_BUTTON_TYPE_COMMENTS') {
        const br = (btn.button as Record<string, unknown> | undefined)
          ?.buttonRenderer as { command?: ResolveCommandPayload } | undefined;
        if (br?.command) {
          commentsCommand = br.command;
        }
      } else if (
        btn?.type === 'TRANSPORT_CONTROLS_BUTTON_TYPE_CHANNEL_BUTTON'
      ) {
        const vor = (btn.button as Record<string, unknown> | undefined)
          ?.videoOwnerRenderer as
          | { navigationEndpoint?: ResolveCommandPayload }
          | undefined;
        if (vor?.navigationEndpoint) {
          fallbackChannelCmd = vor.navigationEndpoint;
        }
      }
    }
  }

  const channelCommand: ResolveCommandPayload | null = channelId
    ? { browseEndpoint: { browseId: channelId } }
    : fallbackChannelCmd;

  if (!hasComments && !channelCommand) {
    videoInfoMap.delete(videoId);
    return;
  }

  if (videoInfoMap.size >= MAX_TRACKED_VIDEOS) {
    const oldest = videoInfoMap.keys().next().value;
    if (oldest !== undefined) videoInfoMap.delete(oldest);
  }
  videoInfoMap.set(videoId, {
    hasComments,
    countText,
    commentsCommand,
    channelCommand
  });

  queueMicrotask(updateButtonsVisibility);
}

const origParse = JSON.parse;
JSON.parse = function (
  text: string,
  reviver?: Parameters<typeof JSON.parse>[1]
) {
  const res = origParse.call(this, text, reviver) as unknown;
  if (
    isFeatureEnabled() &&
    res &&
    typeof res === 'object' &&
    'engagementPanels' in res &&
    'contents' in res
  ) {
    try {
      const obj = res as Record<string, unknown>;
      if (
        obj.contents &&
        typeof obj.contents === 'object' &&
        'singleColumnWatchNextResults' in obj.contents
      ) {
        inspectNextResponse(obj);
      }
    } catch (err) {
      console.warn('[endscreen-comments] JSON.parse inspection error:', err);
    }
  }
  return res;
};

function getWatchVideoId(): string | null {
  if (currentWatchVideoId) return currentWatchVideoId;
  try {
    const url = new URL(location.hash.substring(1), location.href);
    if (url.pathname === '/watch') {
      return url.searchParams.get('v');
    }
  } catch {
    // Ignore malformed hash
  }
  return null;
}

function isOptionsPanelOpen(): boolean {
  const panel = document.querySelector<HTMLElement>('.ytaf-ui-container');
  return Boolean(panel && panel.style.display !== 'none');
}

function getCurrentInfo(): VideoEndscreenInfo | null {
  const videoId = getWatchVideoId();
  if (!videoId) return null;
  return videoInfoMap.get(videoId) ?? null;
}

function getVisibleButtonKinds(): ActionButtonKind[] {
  const info = getCurrentInfo();
  if (!info) return [];
  const kinds: ActionButtonKind[] = [];
  if (info.hasComments) kinds.push('comments');
  if (info.channelCommand) kinds.push('channel');
  return kinds;
}

function shouldShowButtons(): boolean {
  if (!isFeatureEnabled()) return false;
  if (!document.body.classList.contains('WEB_PAGE_TYPE_WATCH')) return false;

  const watchDefault = document.querySelector('ytlr-watch-default');
  if (!watchDefault) return false;

  // ZghAqf = video ended (post-play); VkMtsf = squeezeback overlay open; isgUvd = ad
  if (!watchDefault.classList.contains('ZghAqf')) return false;
  if (watchDefault.classList.contains('VkMtsf')) return false;
  if (watchDefault.classList.contains('isgUvd')) return false;

  const overlayStage = document.querySelector('yt-unified-overlay-stage');
  if (overlayStage?.classList.contains('mEwOgb')) return false;

  return getVisibleButtonKinds().length > 0;
}

function setFocusedButton(
  kind: ActionButtonKind | null,
  source: 'replay' | 'autoplay' | 'pointer' = enteredFrom
) {
  focusedButton = kind;
  if (kind !== null) {
    enteredFrom = source;
  }
  commentsBtnEl?.classList.toggle('ytaf-focused', kind === 'comments');
  channelBtnEl?.classList.toggle('ytaf-focused', kind === 'channel');
}

async function dispatchWatchCommand(cmd: ResolveCommandPayload) {
  setFocusedButton(null);
  try {
    const reg = registry ?? (await ResolveCommandRegistry.getInstance());
    registry = reg;
    reg.dispatchCommand(cmd);
  } catch (err) {
    console.warn('[endscreen-comments] Failed to dispatch command:', err);
  }
}

function openComments() {
  const info = getCurrentInfo();
  void dispatchWatchCommand(info?.commentsCommand ?? DEFAULT_OPEN_COMMENTS_CMD);
}

function openChannel() {
  const info = getCurrentInfo();
  if (!info?.channelCommand) return;
  void dispatchWatchCommand(info.channelCommand);
}

function createActionButton(
  kind: ActionButtonKind,
  labelText: string,
  ariaLabel: string,
  svgPathD: string,
  onClick: () => void
): HTMLButtonElement {
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'ytaf-endscreen-action-btn';
  btn.setAttribute('aria-label', ariaLabel);

  const svgNS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(svgNS, 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('class', 'ytaf-endscreen-action-icon');
  svg.setAttribute('aria-hidden', 'true');
  const path = document.createElementNS(svgNS, 'path');
  path.setAttribute('d', svgPathD);
  svg.appendChild(path);

  const label = document.createElement('span');
  label.textContent = labelText;

  btn.appendChild(svg);
  btn.appendChild(label);

  if (kind === 'comments') {
    const count = document.createElement('span');
    count.className = 'ytaf-endscreen-comments-count';
    btn.appendChild(count);
  }

  btn.addEventListener('click', (evt) => {
    evt.preventDefault();
    evt.stopPropagation();
    onClick();
  });

  btn.addEventListener('mouseenter', () => {
    setFocusedButton(kind, 'pointer');
  });

  btn.addEventListener('mouseleave', () => {
    if (enteredFrom === 'pointer' && focusedButton === kind) {
      setFocusedButton(null);
    }
  });

  return btn;
}

function ensureButtonsContainer(): HTMLDivElement {
  if (!containerEl) {
    containerEl = document.createElement('div');
    containerEl.className = 'ytaf-endscreen-actions';

    commentsBtnEl = createActionButton(
      'comments',
      'Comments',
      'Open comments',
      'M20 2H4c-1.1 0-2 .9-2 2v18l4-4h14c1.1 0 2-.9 2-2V4c0-1.1-.9-2-2-2zm0 14H5.17L4 17.17V4h16v12zM7 9h10v2H7V9zm0-3h10v2H7V6zm0 6h7v2H7v-2z',
      openComments
    );
    channelBtnEl = createActionButton(
      'channel',
      'Channel',
      'Go to channel',
      'M12 12c2.21 0 4-1.79 4-4s-1.79-4-4-4-4 1.79-4 4 1.79 4 4 4zm0 2c-2.67 0-8 1.34-8 4v2h16v-2c0-2.66-5.33-4-8-4z',
      openChannel
    );

    containerEl.appendChild(commentsBtnEl);
    containerEl.appendChild(channelBtnEl);
  }
  return containerEl;
}

function updateButtonsVisibility() {
  const show = shouldShowButtons();
  const watchDefault = document.querySelector('ytlr-watch-default');

  if (!show || !watchDefault) {
    if (containerEl) {
      setFocusedButton(null);
      containerEl.remove();
      containerEl = null;
      commentsBtnEl = null;
      channelBtnEl = null;
    }
    return;
  }

  const container = ensureButtonsContainer();
  if (container.parentElement !== watchDefault) {
    watchDefault.appendChild(container);
  }

  const hasReplay =
    watchDefault.querySelector('ytlr-player-overlay-replay-renderer') !== null;
  container.classList.toggle('ytaf-no-replay', !hasReplay);

  const info = getCurrentInfo();
  if (commentsBtnEl) {
    const showComments = Boolean(info?.hasComments);
    commentsBtnEl.style.display = showComments ? '' : 'none';
    const countEl = commentsBtnEl.querySelector<HTMLElement>(
      '.ytaf-endscreen-comments-count'
    );
    if (countEl) {
      const countStr = info?.countText ?? '';
      countEl.textContent = countStr;
      countEl.style.display = countStr ? '' : 'none';
    }
  }

  if (channelBtnEl) {
    const showChannel = Boolean(info?.channelCommand);
    channelBtnEl.style.display = showChannel ? '' : 'none';
  }

  const visibleKinds = getVisibleButtonKinds();
  if (focusedButton && !visibleKinds.includes(focusedButton)) {
    setFocusedButton(visibleKinds[0] ?? null);
  }
}

function dispatchSyntheticKey(keyCode: number) {
  const target =
    document.querySelector('ytlr-watch-default') ??
    document.activeElement ??
    document.body;
  isSyntheticKey = true;
  try {
    const evt = new KeyboardEvent('keydown', {
      keyCode,
      which: keyCode,
      bubbles: true,
      cancelable: true
    });
    if (evt.keyCode !== keyCode) {
      Object.defineProperty(evt, 'keyCode', { get: () => keyCode });
      Object.defineProperty(evt, 'which', { get: () => keyCode });
    }
    target.dispatchEvent(evt);
  } finally {
    isSyntheticKey = false;
  }
}

function isPivotFocused(watchDefault: Element): boolean {
  const pivot = watchDefault.querySelector('ytlr-pivot');
  if (!pivot) return false;
  return (
    pivot.classList.contains('JZNm2e') ||
    pivot.classList.contains('iVeHBd') ||
    pivot.querySelector('.zylon-focus') !== null
  );
}

function handleKeyDown(evt: KeyboardEvent) {
  if (isSyntheticKey) return;
  if (!containerEl || !containerEl.isConnected) return;
  if (!shouldShowButtons() || isOptionsPanelOpen()) return;

  const watchDefault = document.querySelector('ytlr-watch-default');
  if (!watchDefault) return;

  const visibleKinds = getVisibleButtonKinds();
  if (visibleKinds.length === 0) return;

  const code = evt.keyCode;

  if (focusedButton !== null) {
    const currentIdx = visibleKinds.indexOf(focusedButton);

    if (code === 13 || code === 32) {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      if (focusedButton === 'comments') {
        openComments();
      } else {
        openChannel();
      }
      return;
    }

    if (code === 37) {
      // Left: step to previous endscreen button, or return to Replay
      evt.preventDefault();
      evt.stopImmediatePropagation();
      if (currentIdx > 0) {
        setFocusedButton(visibleKinds[currentIdx - 1]!);
        return;
      }
      setFocusedButton(null);
      if (
        enteredFrom !== 'replay' &&
        watchDefault.querySelector('ytlr-player-overlay-replay-renderer')
      ) {
        dispatchSyntheticKey(37);
      }
      return;
    }

    if (code === 39) {
      // Right: step to next endscreen button, or move to Up Next
      evt.preventDefault();
      evt.stopImmediatePropagation();
      if (currentIdx >= 0 && currentIdx < visibleKinds.length - 1) {
        setFocusedButton(visibleKinds[currentIdx + 1]!);
        return;
      }
      setFocusedButton(null);
      if (
        enteredFrom !== 'autoplay' &&
        watchDefault.querySelector('ytlr-player-overlay-autoplay-renderer')
      ) {
        dispatchSyntheticKey(39);
      }
      return;
    }

    if (code === 40) {
      // Down -> drop into suggested related videos / post-play
      evt.preventDefault();
      evt.stopImmediatePropagation();
      setFocusedButton(null);
      dispatchSyntheticKey(40);
      return;
    }

    if (code === 38) {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      return;
    }

    if (code === 27 || code === 461) {
      evt.preventDefault();
      evt.stopImmediatePropagation();
      setFocusedButton(null);
      return;
    }
    return;
  }

  // Only intercept D-pad entry from post-play overlay (not while browsing pivot shelves)
  if (isPivotFocused(watchDefault)) return;

  const replayFocused =
    watchDefault.querySelector('ytlr-player-overlay-replay-renderer.g9a9wc') !==
    null;
  const autoplayEl = watchDefault.querySelector(
    'ytlr-player-overlay-autoplay-renderer'
  );
  const autoplayFocused =
    autoplayEl !== null &&
    (watchDefault.querySelector('.aPY4F.m99zrd') !== null ||
      autoplayEl.querySelector('.zylon-focus') !== null);

  if (!replayFocused && !autoplayFocused) return;

  if (code === 38) {
    // Up from post-play overlay focuses the first button (Comments)
    evt.preventDefault();
    evt.stopImmediatePropagation();
    setFocusedButton(visibleKinds[0]!, replayFocused ? 'replay' : 'autoplay');
  } else if (code === 39 && replayFocused) {
    // Right from Replay -> first button (Comments)
    evt.preventDefault();
    evt.stopImmediatePropagation();
    setFocusedButton(visibleKinds[0]!, 'replay');
  } else if (code === 37 && autoplayFocused) {
    // Left from Up Next -> last button (Channel)
    evt.preventDefault();
    evt.stopImmediatePropagation();
    setFocusedButton(visibleKinds[visibleKinds.length - 1]!, 'autoplay');
  }
}

function startObserver() {
  if (domObserver) return;
  domObserver = new MutationObserver(() => {
    updateButtonsVisibility();
  });
  domObserver.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class']
  });
  window.addEventListener('keydown', handleKeyDown, true);
  updateButtonsVisibility();
}

function stopObserver() {
  domObserver?.disconnect();
  domObserver = null;
  window.removeEventListener('keydown', handleKeyDown, true);
  if (containerEl) {
    setFocusedButton(null);
    containerEl.remove();
    containerEl = null;
    commentsBtnEl = null;
    channelBtnEl = null;
  }
}

ResolveCommandRegistry.getInstance()
  .then((reg) => {
    registry = reg;
  })
  .catch(() => {
    // Will retry lazily in dispatchWatchCommand
  });

getPlayerManager()
  .then((pm) => {
    pm.addEventListener('newVideo', () => {
      if (pm.playerMode === PlayerMode.NORMAL && pm.currentVideoID) {
        currentWatchVideoId = pm.currentVideoID;
        setFocusedButton(null);
        updateButtonsVisibility();
      }
    });
  })
  .catch(() => {
    // Fallback uses hash URL
  });

if (isFeatureEnabled()) {
  startObserver();
}

configAddChangeListener('endscreenCommentsButton', (evt) => {
  const enabled = Boolean(
    (evt as CustomEvent<{ newValue: boolean }>).detail.newValue
  );
  if (enabled) {
    startObserver();
  } else {
    stopObserver();
  }
});
