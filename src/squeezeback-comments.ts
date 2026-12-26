import { configAddChangeListener, configRead } from './config';
import './squeezeback-comments.css';

interface TvEnvironment {
  feature_switches?: Record<string, unknown>;
}

interface TectonicConfig {
  featureSwitches?: Record<string, unknown>;
}

let trackedVideo: HTMLVideoElement | null = null;
let overlayObserver: MutationObserver | null = null;

function getEnv(): TvEnvironment | undefined {
  return (window as unknown as { environment?: TvEnvironment }).environment;
}

function getTectonic(): TectonicConfig | undefined {
  return (window as unknown as { tectonicConfig?: TectonicConfig })
    .tectonicConfig;
}

function updateVerticalShift() {
  const panel = document.querySelector<HTMLElement>(
    'yt-unified-overlay-stage .RAE3Re.g44Qqe .AmQJbe'
  );
  if (!panel) return;

  const rect = panel.getBoundingClientRect();
  if (rect.width <= 0) return;

  const rootFontPx =
    parseFloat(getComputedStyle(document.documentElement).fontSize) || 24;
  const rightGapPx = 0.75 * rootFontPx;
  // Panel occupies (rect.width + rightGapPx) on the right; shift left by half that.
  const shiftPx = -(rect.width + rightGapPx) / 2;
  document.documentElement.style.setProperty(
    '--ytaf-vertical-shift',
    `${shiftPx}px`
  );
}

function updateVerticalVideoState() {
  const isWatch = document.body?.classList.contains('WEB_PAGE_TYPE_WATCH');
  const video = document.querySelector('video');
  const isVertical = Boolean(
    isWatch &&
    video &&
    video.videoWidth > 0 &&
    video.videoHeight > 0 &&
    video.videoHeight > video.videoWidth
  );

  document.body?.classList.toggle('ytaf-vertical-video', isVertical);

  if (isVertical) {
    updateVerticalShift();
  }
}

function attachVideoListeners() {
  const video = document.querySelector('video');
  if (!video || video === trackedVideo) return;

  trackedVideo = video;
  for (const evt of ['loadedmetadata', 'resize', 'playing', 'emptied']) {
    video.addEventListener(evt, updateVerticalVideoState);
  }
  updateVerticalVideoState();
}

function syncSqueezebackFlags(enabled: boolean) {
  document.body?.classList.toggle('ytaf-squeezeback-enabled', enabled);

  const envSwitches = getEnv()?.feature_switches;
  if (envSwitches) {
    envSwitches.is_squeezeback_capable = enabled;
    envSwitches.is_squeezeback_animatable = enabled;
  }

  const featureSwitches = getTectonic()?.featureSwitches;
  if (featureSwitches) {
    featureSwitches.isSqueezebackCapable = enabled;
    featureSwitches.isSqueezebackAnimatable = enabled;
    featureSwitches.supportsPlayerResizeAnimation = enabled;
  }

  updateVerticalVideoState();
}

function init() {
  const enabled = Boolean(configRead('squeezebackComments'));
  syncSqueezebackFlags(enabled);
  attachVideoListeners();

  overlayObserver = new MutationObserver((mutations) => {
    let shouldCheck = false;
    for (const mut of mutations) {
      if (mut.type === 'attributes') {
        const el = mut.target;
        if (
          el === document.body ||
          (el instanceof Element &&
            (el.id === 'player-container' ||
              el.tagName === 'YT-UNIFIED-OVERLAY-STAGE'))
        ) {
          shouldCheck = true;
          break;
        }
      } else if (mut.type === 'childList') {
        for (const node of mut.addedNodes) {
          if (
            node instanceof Element &&
            (node.tagName === 'VIDEO' ||
              node.classList.contains('AmQJbe') ||
              node.querySelector('video, .AmQJbe') !== null)
          ) {
            shouldCheck = true;
            break;
          }
        }
        if (shouldCheck) break;
      }
    }

    if (shouldCheck) {
      attachVideoListeners();
      updateVerticalVideoState();
    }
  });
  overlayObserver.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: ['class']
  });

  // kabuki-main.js may initialize or overwrite tectonicConfig.featureSwitches shortly after startup.
  let attempts = 0;
  const timer = window.setInterval(() => {
    attempts++;
    const currentEnabled = Boolean(configRead('squeezebackComments'));
    syncSqueezebackFlags(currentEnabled);

    const fs = getTectonic()?.featureSwitches;
    const hasYttv = Boolean((window as unknown as { _yttv?: unknown })._yttv);
    if (
      (hasYttv && fs && fs.isSqueezebackCapable === currentEnabled) ||
      attempts >= 100
    ) {
      clearInterval(timer);
    }
  }, 100);

  window.addEventListener('hashchange', () => {
    syncSqueezebackFlags(Boolean(configRead('squeezebackComments')));
  });
}

init();

configAddChangeListener('squeezebackComments', (evt) => {
  const enabled = Boolean(
    (evt as CustomEvent<{ newValue: boolean }>).detail.newValue
  );
  syncSqueezebackFlags(enabled);
});
