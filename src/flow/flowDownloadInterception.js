import { isFlowGeneratedAssetUrl, isFlowUpscaledAssetUrl } from './flowUrlUtils.js';

// This is the pivot described in docs/superpowers/plans/2026-08-01-flow-integration-plan.md:
// instead of matching Flow's "Download upscaled" menu item in the DOM (fragile --
// Radix internals, hashed classes, exact wording), watch the browser's own
// chrome.downloads.onCreated event for ANY download whose URL is a Flow asset, and
// intercept it there regardless of which UI path produced it. This needs no
// MAIN-world script and no DOM matching at all -- it operates purely on the
// chrome.downloads.DownloadItem the browser already hands the extension.
//
// The one real risk this doesn't remove: if Flow's own page JS fetches the asset
// itself and hands the browser a `blob:`/`data:` URL to save (rather than pointing
// the browser straight at the real `flow-content.google` signed URL), the
// DownloadItem's `.url`/`.finalUrl` will be that blob/data URL -- which is scoped to
// the page's document and cannot be re-fetched from here. That case would still need
// a page-context (MAIN-world) fetch hook. This has not been confirmed live either
// way yet; `isInterceptableFlowDownloadItem` below correctly declines blob:/data:
// URLs rather than guessing, so it fails closed (falls through to the native
// unmodified download) instead of erroring.

const FLOW_REFERRER_PATTERN = /^https:\/\/labs\.google\/fx\//i;

function resolveDownloadItemUrl(item) {
  if (!item || typeof item !== 'object') return '';
  const finalUrl = typeof item.finalUrl === 'string' ? item.finalUrl.trim() : '';
  if (finalUrl) return finalUrl;
  const url = typeof item.url === 'string' ? item.url.trim() : '';
  return url;
}

function isReFetchableUrl(url) {
  return typeof url === 'string' && url.length > 0 && !/^(blob|data):/i.test(url);
}

/**
 * True when a chrome.downloads.DownloadItem is a Flow asset this extension should
 * take over: cancel the native save, fetch the bytes itself, run them through the
 * watermark engine, and re-save the processed result under the same filename.
 *
 * `flow-content.google` (the confirmed upscaled-asset signed-URL host) is always
 * eligible on its own -- it's Flow-exclusive, no other flow shares that host.
 * `googleusercontent.com`/`googleapis.com` base-resolution assets are only eligible
 * when the download's own referrer is a Flow page, since Gemini serves its images
 * from those same hosts and must never be double-processed here (Gemini's own
 * substitution already happens upstream of the browser ever seeing a raw file).
 */
export function isInterceptableFlowDownloadItem(item) {
  const url = resolveDownloadItemUrl(item);
  if (!isReFetchableUrl(url)) return false;

  if (isFlowUpscaledAssetUrl(url)) return true;

  if (isFlowGeneratedAssetUrl(url)) {
    const referrer = typeof item?.referrer === 'string' ? item.referrer : '';
    return FLOW_REFERRER_PATTERN.test(referrer);
  }

  return false;
}

/**
 * The filename to re-save the processed result under. Chrome's suggested filename
 * for a signed CDN URL is often an opaque id (e.g. "<uuid>_upsampled") with no
 * extension override applied yet -- prefer whatever Chrome already resolved
 * (`item.filename`) since it already accounts for the response's real
 * Content-Disposition/mime type, falling back to the raw suggested filename field
 * some DownloadItem shapes expose instead.
 */
export function resolveFlowDownloadFilename(item) {
  const filename = typeof item?.filename === 'string' ? item.filename.trim() : '';
  if (filename) return filename;
  const suggested = typeof item?.suggestedFilename === 'string' ? item.suggestedFilename.trim() : '';
  return suggested;
}
