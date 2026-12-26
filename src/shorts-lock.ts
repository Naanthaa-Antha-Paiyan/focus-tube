/**
 * "Lock Shorts to one video": while the YouTube TV Shorts page is showing,
 * block every way of moving to the next/previous Short.
 *
 * Findings from inspecting a real TV (webOS 2026, youtube.leanback.v4):
 *  - The URL stays "#/" while a Short plays, so it can't be used to detect Shorts.
 *  - Shorts are a <ytlr-shorts-page> (inside <yt-route>) that is always in the
 *    DOM and gets the class "zylon-hidden" when not shown.
 *  - Paging is a <yt-virtual-list> inside it; Up/Down on the focused player
 *    (<ytlr-thumbnail-details>) moves it. The like/comment/remix/more buttons
 *    are <ytlr-reel-action-bar-view-model>, the channel row is
 *    <ytlr-reel-player-header-renderer>; Up/Down there must keep working.
 */
import { configRead } from './config';

// Up / Down arrows, PageUp / PageDown, webOS remote CH+ / CH-.
const BLOCKED_KEYS = new Set([38, 40, 33, 34, 427, 428]);
const ALLOWED_AREA_SELECTOR = [
  'ytlr-reel-action-bar-view-model',
  'ytlr-reel-player-header-renderer',
  '[class*="comment" i]',
  'ytlr-engagement-panel',
  'yt-overlay-toast-renderer'
].join(',');
// Elements whose tag name suggests comments/panels/menus (not caught by class).
const ALLOWED_TAG_RE = /comment|engagement|panel|dialog|menu|sheet/i;

function shortsPage(): Element | null {
  const page = document.querySelector('ytlr-shorts-page');
  return page && !page.classList.contains('zylon-hidden') ? page : null;
}

function isActive(): boolean {
  return configRead('lockShortsScroll') && shortsPage() !== null;
}

function inAllowedArea(target: EventTarget | null): boolean {
  const start =
    target instanceof Element && target !== document.body
      ? target
      : document.activeElement;
  let el: Element | null = start;
  while (el) {
    if (el.matches(ALLOWED_AREA_SELECTOR) || ALLOWED_TAG_RE.test(el.tagName)) {
      return true;
    }
    el = el.parentElement;
  }
  return false;
}

function block(evt: Event) {
  evt.preventDefault();
  evt.stopImmediatePropagation();
}

const SEEK_SECONDS = 5;

/** Up = forward, Down = back, only on keydown (auto-repeat keeps firing it). */
function seek(evt: KeyboardEvent) {
  if (evt.type !== 'keydown') return;
  const video = document.querySelector('video');
  if (!video || !isFinite(video.duration)) return;
  const delta = evt.keyCode === 38 ? SEEK_SECONDS : -SEEK_SECONDS;
  // Clamp just before the end so the Short doesn't loop by accident.
  video.currentTime = Math.max(
    0,
    Math.min(video.duration - 0.25, video.currentTime + delta)
  );
}

function keyHandler(evt: KeyboardEvent) {
  if (!BLOCKED_KEYS.has(evt.keyCode) || !isActive()) return;
  if (inAllowedArea(document.activeElement)) return;
  block(evt);
  if (evt.keyCode === 38 || evt.keyCode === 40) seek(evt);
}

function scrollHandler(evt: Event) {
  if (!isActive() || inAllowedArea(evt.target)) return;
  block(evt);
}

for (const type of ['keydown', 'keypress', 'keyup'] as const) {
  window.addEventListener(type, keyHandler, true);
}
for (const type of ['wheel', 'mousewheel', 'touchmove'] as const) {
  window.addEventListener(type, scrollHandler, {
    capture: true,
    passive: false
  });
}

// Safety net: if the list still paged (translateY of the virtual list changed
// from the Short that was open), snap back by ignoring nothing here — we only
// log it so it shows up in the inspector console.
let lastTransform: string | null = null;
setInterval(() => {
  const page = shortsPage();
  if (!page || !configRead('lockShortsScroll')) {
    lastTransform = null;
    return;
  }
  const list = page.querySelector<HTMLElement>('yt-virtual-list > div');
  const t = list?.style.transform ?? null;
  if (lastTransform !== null && t !== null && t !== lastTransform) {
    console.warn('Shorts lock: list moved', lastTransform, '->', t);
  }
  lastTransform = t;
}, 500);
