import {
  ResolveCommandRegistry,
  type ResolveCommandHook,
  type ResolveCommandPayload
} from './app_api';
import { configRead } from './config';

const hook: ResolveCommandHook = function (resolveCommand, payload, extra) {
  if (!configRead('shortsInWatchPlayer')) {
    return resolveCommand(payload, extra);
  }

  const reel = payload.reelWatchEndpoint as Record<string, unknown> | undefined;
  const videoId = reel && typeof reel.videoId === 'string' ? reel.videoId : '';

  if (!videoId) {
    return resolveCommand(payload, extra);
  }

  const watchEndpoint: Record<string, unknown> = { videoId };
  if (reel?.watchEndpointSupportedOnesieConfig) {
    watchEndpoint.watchEndpointSupportedOnesieConfig =
      reel.watchEndpointSupportedOnesieConfig;
  }

  const nextPayload: ResolveCommandPayload = {
    watchEndpoint
  };
  if (payload.clickTrackingParams !== undefined) {
    nextPayload.clickTrackingParams = payload.clickTrackingParams;
  }

  return resolveCommand(nextPayload, extra);
};

ResolveCommandRegistry.getInstance()
  .then((registry) => {
    registry.setHook('reelWatchEndpoint', hook);
  })
  .catch((err) => {
    console.warn('[shorts-in-watch] Failed to hook reelWatchEndpoint:', err);
  });
