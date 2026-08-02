const GOOGLEUSERCONTENT_HOST_PATTERN = /(^|\.)googleusercontent\.com$/i;
const GOOGLEAPIS_HOST_PATTERN = /(^|\.)googleapis\.com$/i;
const FLOW_ORIGIN = 'https://labs.google';

// Confirmed against a working reference implementation (see
// docs/superpowers/plans/2026-08-01-flow-integration-plan.md, Phase 0): Flow's
// generated-media tiles are <img>/<video> elements whose src is either an absolute
// googleusercontent.com/googleapis.com CDN URL, or a Flow-relative path that needs
// `https://labs.google` prefixed onto it. There is no confirmed Gemini-style
// `gg-*`/`rd-*` path-variant scheme for Flow yet -- do not invent one without real
// samples (see AGENTS.md "Data-Driven Watermark Investigation").
export function resolveFlowAssetUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || rawUrl.length === 0) return '';
  const trimmed = rawUrl.trim();
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) {
    return trimmed;
  }
  if (trimmed.startsWith('/')) {
    return `${FLOW_ORIGIN}${trimmed}`;
  }
  return trimmed;
}

export function isFlowAssetHost(hostname) {
  if (typeof hostname !== 'string' || hostname.length === 0) return false;
  return GOOGLEUSERCONTENT_HOST_PATTERN.test(hostname) || GOOGLEAPIS_HOST_PATTERN.test(hostname);
}

export function isFlowGeneratedAssetUrl(url) {
  const resolved = resolveFlowAssetUrl(url);
  if (!resolved) return false;
  try {
    const parsed = new URL(resolved);
    return isFlowAssetHost(parsed.hostname);
  } catch {
    return false;
  }
}

// Locale segment shape confirmed live (e.g. /fx/fr/tools/flow/..., /fx/zh-TW/tools/flow/...).
const FLOW_LOCALE_SEGMENT = '(?:\\/[a-z]{2,}(?:-[a-zA-Z]{2,})?)?';
const FLOW_PROJECT_URL_PATTERN = new RegExp(
  `^https:\\/\\/labs\\.google\\/fx${FLOW_LOCALE_SEGMENT}\\/tools\\/flow\\/project\\/`,
  'i'
);
const FLOW_TOOL_URL_PATTERN = new RegExp(
  `^https:\\/\\/labs\\.google\\/fx${FLOW_LOCALE_SEGMENT}\\/tools\\/flow(?:\\/|$)`,
  'i'
);

export function isFlowProjectPageUrl(url) {
  return typeof url === 'string' && FLOW_PROJECT_URL_PATTERN.test(url);
}

export function isFlowToolPageUrl(url) {
  return typeof url === 'string' && FLOW_TOOL_URL_PATTERN.test(url);
}

// --- "Download upscaled" asset delivery -----------------------------------
//
// Confirmed live for the video case (docs/superpowers/plans/2026-08-01-flow-integration-plan.md,
// Phase 0): the upscaled asset is served from a DIFFERENT host than the base-
// resolution gallery CDN above -- a GCP Cloud CDN-style signed URL:
//   https://flow-content.google/video/<id>_upsampled?Expires=...&KeyName=labs-flow-prod-cdn-key&Signature=...
// The `/image/<id>_upsampled` path is assumed symmetric for the image/2K case but
// has NOT been independently confirmed via a live capture -- treat as a working
// assumption, not fact, until verified.

const FLOW_UPSCALED_ASSET_HOST = 'flow-content.google';
const FLOW_UPSCALED_ASSET_PATH_PATTERN = /^\/(video|image)\/([^/?#]+)_upsampled$/i;
const FLOW_SIGNED_URL_REQUIRED_PARAMS = ['Expires', 'KeyName', 'Signature'];

export function classifyFlowUpscaledAssetUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return null;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return null;
  }

  if (parsed.hostname.toLowerCase() !== FLOW_UPSCALED_ASSET_HOST) return null;

  const pathMatch = FLOW_UPSCALED_ASSET_PATH_PATTERN.exec(parsed.pathname);
  if (!pathMatch) return null;

  const hasSignedUrlParams = FLOW_SIGNED_URL_REQUIRED_PARAMS.every(
    (paramName) => parsed.searchParams.has(paramName)
  );
  if (!hasSignedUrlParams) return null;

  return {
    mediaKind: pathMatch[1].toLowerCase(),
    mediaId: pathMatch[2]
  };
}

export function isFlowUpscaledAssetUrl(url) {
  return classifyFlowUpscaledAssetUrl(url) !== null;
}

// --- tRPC media-id -> URL resolution step (fires just before the asset above) ---
// Confirmed live: GET labs.google/fx/api/trpc/media.getMediaUrlRedirect?name=<id>_upsampled

const FLOW_MEDIA_URL_REDIRECT_HOST = 'labs.google';
const FLOW_MEDIA_URL_REDIRECT_PATH_PATTERN = new RegExp(
  `^\\/fx${FLOW_LOCALE_SEGMENT}\\/api\\/trpc\\/media\\.getMediaUrlRedirect$`,
  'i'
);

export function isFlowUpscaledMediaUrlRedirectRequestUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  if (parsed.hostname.toLowerCase() !== FLOW_MEDIA_URL_REDIRECT_HOST) return false;
  if (!FLOW_MEDIA_URL_REDIRECT_PATH_PATTERN.test(parsed.pathname)) return false;

  const name = parsed.searchParams.get('name') || '';
  return name.endsWith('_upsampled');
}

// --- Async upscale job polling (video case; confirmed fired repeatedly while a
// job is in flight) -- used only as a "job still alive, keep the intent window
// armed" signal, not for parsing job status out of its (unobserved) response body.

const FLOW_ASYNC_VIDEO_STATUS_HOST = 'aisandbox-pa.googleapis.com';
const FLOW_ASYNC_VIDEO_STATUS_PATH = '/v1/video:batchCheckAsyncVideoGenerationStatus';

export function isFlowAsyncVideoUpscaleStatusPollUrl(url) {
  if (typeof url !== 'string' || url.length === 0) return false;

  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    return false;
  }

  return parsed.hostname.toLowerCase() === FLOW_ASYNC_VIDEO_STATUS_HOST
    && parsed.pathname === FLOW_ASYNC_VIDEO_STATUS_PATH;
}
