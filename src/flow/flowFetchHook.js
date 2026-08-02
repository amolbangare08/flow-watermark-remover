import { isFlowUpscaledAssetUrl } from './flowUrlUtils.js';

// Confirmed live (docs/superpowers/plans/2026-08-01-flow-integration-plan.md, Phase 2
// pivot): Flow's "Download upscaled" action fetches the asset itself in page JS and
// hands the browser a `blob:` URL to save -- there is no real network URL for
// chrome.downloads to see. The only place to intercept the real bytes is the page's
// own `fetch()` call to the signed `flow-content.google` URL, before it becomes an
// opaque blob. Unlike Gemini's downloadHook.js, no click-triggered intent gate is
// needed here: `isFlowUpscaledAssetUrl`'s host + signed-URL-query fingerprint is
// specific enough to match unconditionally.

function buildProcessedResponse(response, blob) {
  const headers = new Headers(response.headers);
  if (blob.type) {
    headers.set('content-type', blob.type);
  }
  return new Response(blob, {
    status: response.status,
    statusText: response.statusText,
    headers
  });
}

function resolveMediaKindFromBlob(blob) {
  const type = typeof blob?.type === 'string' ? blob.type : '';
  if (type.startsWith('image/')) return 'image';
  if (type.startsWith('video/')) return 'video';
  return null;
}

// Diagnostic-only: broader than isFlowUpscaledAssetUrl's strict match, so a
// near-miss (e.g. the image path turning out not to be symmetric with the
// confirmed video path) is visible in the console instead of silently doing
// nothing. Never used to decide whether to process a request.
const DIAGNOSTIC_URL_PATTERN = /flow-content\.google|upsampled|getMediaUrlRedirect/i;

/**
 * @param originalFetch the real `window.fetch`, bound to the page's window
 * @param processBlob async (blob, { mediaKind, url }) => processedBlob -- called only
 *   for URLs matching `isFlowUpscaledAssetUrl`. Should itself decide what to do for
 *   an unsupported mediaKind (e.g. return the blob unchanged for video) -- this hook
 *   makes no assumption about which media kinds are actually supported.
 */
export function createFlowUpscaledAssetFetchHook({
  originalFetch,
  processBlob,
  logger = console
}) {
  if (typeof originalFetch !== 'function') {
    throw new TypeError('originalFetch must be a function');
  }
  if (typeof processBlob !== 'function') {
    throw new TypeError('processBlob must be a function');
  }

  return async function flowUpscaledAssetFetchHook(...args) {
    const input = args[0];
    const url = typeof input === 'string' ? input : input?.url;

    if (typeof url === 'string' && DIAGNOSTIC_URL_PATTERN.test(url)) {
      logger?.log?.('[Gemini Watermark Remover · Flow] fetch() seen for a download-asset-looking URL:', {
        url,
        matchesStrictClassifier: isFlowUpscaledAssetUrl(url)
      });
    }

    if (!isFlowUpscaledAssetUrl(url)) {
      return originalFetch(...args);
    }

    const response = await originalFetch(...args);
    if (!response?.ok || typeof response.clone !== 'function') {
      return response;
    }

    const fallbackResponse = response.clone();

    try {
      const blob = await response.blob();
      const mediaKind = resolveMediaKindFromBlob(blob);
      const processedBlob = await processBlob(blob, { mediaKind, url });
      return buildProcessedResponse(response, processedBlob);
    } catch (error) {
      logger?.warn?.('[Gemini Watermark Remover · Flow] Failed to process upscaled asset, passing through the original:', error);
      return fallbackResponse;
    }
  };
}

export function installFlowUpscaledAssetFetchHook(targetWindow, options = {}) {
  if (!targetWindow || typeof targetWindow !== 'object') {
    throw new TypeError('targetWindow must be an object');
  }

  const originalFetch = typeof options.originalFetch === 'function'
    ? options.originalFetch
    : targetWindow.fetch.bind(targetWindow);

  const hook = createFlowUpscaledAssetFetchHook({
    ...options,
    originalFetch
  });

  targetWindow.fetch = hook;
  return hook;
}
