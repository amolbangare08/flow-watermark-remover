import { removeWatermarkFromImage } from '../sdk/browser.js';
import {
  GWR_EXTENSION_STATE_REQUEST,
  GWR_EXTENSION_STATE_RESPONSE,
  GWR_FLOW_PROCESS_DOWNLOAD_REQUEST,
  GWR_FLOW_PROCESS_DOWNLOAD_RESPONSE
} from './messageTypes.js';

const LOG_PREFIX = '[Gemini Watermark Remover · Flow]';
const FLOW_EXTENSION_ENABLED_STORAGE_KEY = 'gwrFlowEnabled';

// Mirrors isolatedBridge.js's GWR_EXTENSION_STATE_REQUEST relay, but checks Flow's
// own `gwrFlowEnabled` storage key (set by the "Enable on Flow" popup toggle)
// instead of Gemini's `gwrEnabled`. flowContentMain.js (MAIN world) posts this
// request and waits for the response before installing its fetch hook.
function readFlowExtensionEnabled(callback) {
  chrome.storage.local.get({ [FLOW_EXTENSION_ENABLED_STORAGE_KEY]: true }, (items) => {
    callback(items?.[FLOW_EXTENSION_ENABLED_STORAGE_KEY] !== false);
  });
}

window.addEventListener('message', (event) => {
  if (event.source !== window) return;
  const data = event.data || {};
  if (data.type !== GWR_EXTENSION_STATE_REQUEST || !data.requestId) return;

  readFlowExtensionEnabled((enabled) => {
    window.postMessage({
      type: GWR_EXTENSION_STATE_RESPONSE,
      requestId: data.requestId,
      enabled
    }, '*');
  });
});

function bytesToBlob(bytes, mimeType) {
  const buffer = new Uint8Array(Array.isArray(bytes) ? bytes : []);
  return new Blob([buffer], { type: mimeType || 'application/octet-stream' });
}

function inferDownloadExtensionFromMimeType(mimeType = '') {
  const normalized = typeof mimeType === 'string' ? mimeType.trim().toLowerCase() : '';
  if (normalized === 'image/jpeg' || normalized === 'image/jpg') return '.jpg';
  if (normalized === 'image/webp') return '.webp';
  return '.png';
}

function triggerBlobDownload(blob, fileName) {
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = fileName || `flow-download${inferDownloadExtensionFromMimeType(blob.type)}`;

  let appended = false;
  try {
    if (document.body?.appendChild) {
      document.body.appendChild(anchor);
      appended = true;
    }
    anchor.click();
  } finally {
    if (typeof anchor.remove === 'function') {
      anchor.remove();
    } else if (appended && document.body?.removeChild) {
      document.body.removeChild(anchor);
    }
    URL.revokeObjectURL(objectUrl);
  }
}

async function decodeImageElement(blob) {
  const objectUrl = URL.createObjectURL(blob);
  try {
    const image = new Image();
    image.src = objectUrl;
    if (typeof image.decode === 'function') {
      await image.decode();
    } else {
      await new Promise((resolve, reject) => {
        image.onload = resolve;
        image.onerror = reject;
      });
    }
    return image;
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

function canvasToBlob(canvas, mimeType) {
  return new Promise((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (blob) {
        resolve(blob);
      } else {
        reject(new Error('canvas.toBlob returned null'));
      }
    }, mimeType || 'image/png');
  });
}

async function processFlowImageDownload({ bytes, mimeType, filename }) {
  const originalBlob = bytesToBlob(bytes, mimeType);
  const image = await decodeImageElement(originalBlob);
  const { canvas } = await removeWatermarkFromImage(image);
  const processedBlob = await canvasToBlob(canvas, mimeType);
  triggerBlobDownload(processedBlob, filename);
}

function processFlowUnsupportedMediaDownload({ bytes, mimeType, filename }) {
  // Best-Effort Product Principle (AGENTS.md): video watermark removal isn't wired
  // into this path yet -- return the original, unprocessed download rather than
  // losing the user's file entirely.
  triggerBlobDownload(bytesToBlob(bytes, mimeType), filename);
}

async function handleProcessDownloadRequest(message, sendResponse) {
  const { bytes, mimeType, filename, mediaKind } = message.payload || {};
  try {
    if (mediaKind === 'image') {
      await processFlowImageDownload({ bytes, mimeType, filename });
    } else {
      console.warn(`${LOG_PREFIX} No processing wired up yet for mediaKind="${mediaKind}" -- saving the original download unprocessed.`);
      processFlowUnsupportedMediaDownload({ bytes, mimeType, filename });
    }
    sendResponse({ type: GWR_FLOW_PROCESS_DOWNLOAD_RESPONSE, ok: true });
  } catch (error) {
    console.warn(`${LOG_PREFIX} Failed to process download, falling back to the original file:`, error);
    try {
      processFlowUnsupportedMediaDownload({ bytes, mimeType, filename });
    } catch (fallbackError) {
      console.warn(`${LOG_PREFIX} Fallback download also failed:`, fallbackError);
    }
    sendResponse({
      type: GWR_FLOW_PROCESS_DOWNLOAD_RESPONSE,
      ok: false,
      error: String(error?.message || error)
    });
  }
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (!message || message.type !== GWR_FLOW_PROCESS_DOWNLOAD_REQUEST) {
    return false;
  }

  void handleProcessDownloadRequest(message, sendResponse);
  return true;
});

console.log(`${LOG_PREFIX} Ready`);
