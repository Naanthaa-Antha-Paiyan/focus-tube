import { configRead } from './config';

/**
 * Removes the "Shorts" entry from the side nav (guide) by filtering it out of
 * the guide response, so no blank gap or focusable ghost entry is left (hiding
 * the DOM node doesn't work: YouTube re-renders it and focus can still land
 * on it). The entry is recognised by its reelWatchEndpoint, not its label, so
 * it works in any language. Also drops "resume to Shorts" on startup.
 */

interface GuideEntry {
  guideEntryRenderer?: { navigationEndpoint?: { reelWatchEndpoint?: unknown } };
}
interface GuideSection {
  items?: GuideEntry[];
}
interface GuideResponse {
  items?: { guideSectionRenderer?: GuideSection }[];
  startupBehaviours?: Record<string, unknown>[];
}

const originalParse = JSON.parse;

JSON.parse = function (...args: Parameters<typeof JSON.parse>) {
  const res = originalParse.apply(this, args) as unknown;

  if (!configRead('hideShortsNav')) return res;

  try {
    const guide = res as GuideResponse | null;
    if (guide && Array.isArray(guide.items)) {
      for (const section of guide.items) {
        const sec = section?.guideSectionRenderer;
        if (!sec || !Array.isArray(sec.items)) continue;
        const before = sec.items.length;
        sec.items = sec.items.filter(
          (e) =>
            e?.guideEntryRenderer?.navigationEndpoint?.reelWatchEndpoint == null
        );
        if (sec.items.length !== before)
          console.info('Removed Shorts from guide');
      }
      if (Array.isArray(guide.startupBehaviours)) {
        guide.startupBehaviours = guide.startupBehaviours.filter(
          (b) => !('launchToShorts' in b)
        );
      }
    }
  } catch (err) {
    console.warn('hide-shorts-nav failed:', err);
  }

  return res;
};
