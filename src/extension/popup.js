const EXTENSION_ENABLED_STORAGE_KEY = 'gwrEnabled';
const FLOW_EXTENSION_ENABLED_STORAGE_KEY = 'gwrFlowEnabled';
const GEMINI_ORIGIN_PATTERN = /^https:\/\/(?:business\.)?gemini\.google\//i;
const FLOW_ORIGIN_PATTERN = /^https:\/\/labs\.google\/fx\//i;

function getExtensionApi() {
  return globalThis.chrome || null;
}

function getManifestVersion() {
  const manifest = getExtensionApi()?.runtime?.getManifest?.();
  return typeof manifest?.version === 'string' ? manifest.version : '';
}

function getCurrentActiveTab() {
  return new Promise((resolve) => {
    const extensionApi = getExtensionApi();
    if (!extensionApi?.tabs?.query) {
      resolve(null);
      return;
    }

    extensionApi.tabs.query({ active: true, currentWindow: true }, (tabs) => {
      resolve(Array.isArray(tabs) ? tabs[0] || null : null);
    });
  });
}

async function reloadCurrentTabIfMatches(originPattern) {
  const tab = await getCurrentActiveTab();
  if (!tab?.id || !originPattern.test(tab.url || '')) {
    return;
  }
  getExtensionApi()?.tabs?.reload?.(tab.id);
}

function readStoredEnabled(storageKey, callback) {
  const storage = getExtensionApi()?.storage?.local;
  if (!storage?.get) {
    callback(true);
    return;
  }

  storage.get({ [storageKey]: true }, (items) => {
    callback(items?.[storageKey] !== false);
  });
}

function writeStoredEnabled(storageKey, enabled, callback) {
  const storage = getExtensionApi()?.storage?.local;
  if (!storage?.set) {
    callback?.();
    return;
  }

  storage.set({ [storageKey]: Boolean(enabled) }, callback);
}

function wireEnableToggle({ toggleId, storageKey, originPattern }) {
  const toggle = document.getElementById(toggleId);
  if (!toggle) return;

  readStoredEnabled(storageKey, (enabled) => {
    toggle.checked = enabled;
  });

  toggle.addEventListener('change', () => {
    writeStoredEnabled(storageKey, toggle.checked, () => {
      void reloadCurrentTabIfMatches(originPattern);
    });
  });
}

document.addEventListener('DOMContentLoaded', () => {
  const versionLabel = document.getElementById('extension-version');

  if (versionLabel) {
    const version = getManifestVersion();
    versionLabel.textContent = version ? `v${version}` : '';
  }

  wireEnableToggle({
    toggleId: 'enable-toggle',
    storageKey: EXTENSION_ENABLED_STORAGE_KEY,
    originPattern: GEMINI_ORIGIN_PATTERN
  });

  wireEnableToggle({
    toggleId: 'enable-flow-toggle',
    storageKey: FLOW_EXTENSION_ENABLED_STORAGE_KEY,
    originPattern: FLOW_ORIGIN_PATTERN
  });
});
