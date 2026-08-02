import {
  GWR_EXTENSION_GM_XHR_REQUEST,
  GWR_FLOW_PROCESS_DOWNLOAD_REQUEST
} from './messageTypes.js';
import {
  isInterceptableFlowDownloadItem,
  resolveFlowDownloadFilename
} from '../flow/flowDownloadInterception.js';
import { classifyFlowUpscaledAssetUrl, isFlowToolPageUrl } from '../flow/flowUrlUtils.js';

console.log('[Gemini Watermark Remover] Service worker loaded, downloads permission:', Boolean(chrome.downloads?.onCreated));

function normalizeRequestHeaders(headers = {}) {
  if (!headers || typeof headers !== 'object') {
    return {};
  }
  return Object.fromEntries(
    Object.entries(headers)
      .filter(([name, value]) => name && value != null)
      .map(([name, value]) => [name, String(value)])
  );
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== GWR_EXTENSION_GM_XHR_REQUEST) {
    return false;
  }

  const request = message.request || {};
  fetch(request.url, {
    method: request.method || 'GET',
    headers: normalizeRequestHeaders(request.headers),
    body: request.data ?? undefined,
    credentials: 'omit',
    redirect: 'follow'
  }).then(async (response) => {
    const buffer = await response.arrayBuffer();
    sendResponse({
      ok: response.ok,
      finalUrl: response.url,
      status: response.status,
      statusText: response.statusText,
      headers: Object.fromEntries(response.headers.entries()),
      bytes: Array.from(new Uint8Array(buffer))
    });
  }).catch((error) => {
    sendResponse({
      ok: false,
      finalUrl: request.url || '',
      status: 0,
      statusText: '',
      headers: {},
      bytes: [],
      error: String(error?.message || error)
    });
  });

  return true;
});

// --- Flow "Download upscaled" interception -----------------------------------
// See docs/superpowers/plans/2026-08-01-flow-integration-plan.md, Phase 2. Rather
// than matching Flow's DOM/menu, take over ANY chrome.downloads item that resolves
// to a Flow asset URL, cancel the native save, fetch the bytes ourselves, hand them
// to the Flow tab's isolated content script (which has the DOM/Canvas access this
// service worker lacks) to run the watermark engine, and let that script re-trigger
// the actual save with the processed result.

function resolveMediaKindFromResponse(response, url) {
  const contentType = response.headers.get('content-type') || '';
  if (contentType.startsWith('image/')) return 'image';
  if (contentType.startsWith('video/')) return 'video';
  // Signed CDN responses sometimes serve a generic content-type
  // (application/octet-stream) -- fall back to the URL's own classification.
  return classifyFlowUpscaledAssetUrl(url)?.mediaKind || null;
}

async function findActiveFlowTabId() {
  const tabs = await chrome.tabs.query({ url: 'https://labs.google/fx/*' });
  const flowTab = tabs.find((tab) => isFlowToolPageUrl(tab.url || ''));
  return flowTab?.id ?? null;
}

async function takeOverFlowDownloadItem(item) {
  const url = item.finalUrl || item.url;
  const filename = resolveFlowDownloadFilename(item);

  try {
    await chrome.downloads.cancel(item.id);
  } catch (error) {
    console.warn('[Gemini Watermark Remover · Flow] Failed to cancel native download, letting it proceed unprocessed:', error);
    return;
  }

  let response;
  try {
    response = await fetch(url, { credentials: 'omit' });
    if (!response.ok) {
      throw new Error(`Failed to fetch Flow asset: ${response.status} ${response.statusText}`);
    }
  } catch (error) {
    console.warn('[Gemini Watermark Remover · Flow] Failed to fetch cancelled download; nothing was saved:', error);
    return;
  }

  const mediaKind = resolveMediaKindFromResponse(response, url);
  const mimeType = response.headers.get('content-type') || '';
  const buffer = await response.arrayBuffer();

  const tabId = await findActiveFlowTabId();
  if (!tabId) {
    console.warn('[Gemini Watermark Remover · Flow] No open Flow tab found to process the download; nothing was saved.');
    return;
  }

  chrome.tabs.sendMessage(tabId, {
    type: GWR_FLOW_PROCESS_DOWNLOAD_REQUEST,
    payload: {
      bytes: Array.from(new Uint8Array(buffer)),
      mimeType,
      filename,
      mediaKind
    }
  }, (result) => {
    if (chrome.runtime.lastError) {
      console.warn('[Gemini Watermark Remover · Flow] Flow tab did not respond to process-download request:', chrome.runtime.lastError.message);
      return;
    }
    if (!result?.ok) {
      console.warn('[Gemini Watermark Remover · Flow] Flow tab reported a processing failure:', result?.error);
    }
  });
}

if (chrome.downloads?.onCreated) {
  chrome.downloads.onCreated.addListener((item) => {
    // Diagnostic: chrome.downloads.onCreated fires for every download the browser
    // makes, not just Flow's -- log the fields our matching logic actually looks at
    // so a silent "nothing happened" is debuggable instead of a dead end. This is
    // intentionally unconditional (not gated behind a match) while this integration
    // is still being verified against real Flow downloads.
    console.log('[Gemini Watermark Remover · Flow] downloads.onCreated:', {
      url: item?.url,
      finalUrl: item?.finalUrl,
      referrer: item?.referrer,
      filename: item?.filename
    });

    if (!isInterceptableFlowDownloadItem(item)) {
      console.log('[Gemini Watermark Remover · Flow] Not treating this as a Flow asset to intercept.');
      return;
    }
    void takeOverFlowDownloadItem(item);
  });
}
