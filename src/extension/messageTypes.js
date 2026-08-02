export const GWR_EXTENSION_GM_XHR_REQUEST = 'GWR_EXTENSION_GM_XHR_REQUEST';
export const GWR_EXTENSION_GM_XHR_RESPONSE = 'GWR_EXTENSION_GM_XHR_RESPONSE';
export const GWR_EXTENSION_STATE_REQUEST = 'GWR_EXTENSION_STATE_REQUEST';
export const GWR_EXTENSION_STATE_RESPONSE = 'GWR_EXTENSION_STATE_RESPONSE';

// Sent by the service worker (after cancelling a chrome.downloads item it took over
// and fetching the raw bytes itself) to the Flow tab's isolated content script, which
// has the DOM/Canvas access the service worker lacks to actually run the watermark
// engine and re-trigger the download with the processed result.
export const GWR_FLOW_PROCESS_DOWNLOAD_REQUEST = 'GWR_FLOW_PROCESS_DOWNLOAD_REQUEST';
export const GWR_FLOW_PROCESS_DOWNLOAD_RESPONSE = 'GWR_FLOW_PROCESS_DOWNLOAD_RESPONSE';
