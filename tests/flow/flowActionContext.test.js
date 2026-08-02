import test from 'node:test';
import assert from 'node:assert/strict';

import {
    resolveFlowDownloadMenuItemLabel,
    isFlowUpscaledDownloadMenuItemTarget,
    createFlowUpscaleDownloadIntentGate
} from '../../src/flow/flowActionContext.js';

function makeSpan(text) {
    return { textContent: text };
}

function makeMenuItem({ spans = [], ariaDisabled = 'false', disabled = false } = {}) {
    const menuItem = {
        disabled,
        querySelectorAll(selector) {
            assert.equal(selector, 'span');
            return spans;
        },
        getAttribute(name) {
            if (name === 'aria-disabled') return ariaDisabled;
            return null;
        }
    };
    return menuItem;
}

function makeTargetInsideMenuItem(menuItem) {
    return {
        closest(selector) {
            assert.equal(selector, 'button[role="menuitem"]');
            return menuItem;
        }
    };
}

test('resolveFlowDownloadMenuItemLabel should read the resolution + quality-tag span pair', () => {
    const menuItem = makeMenuItem({ spans: [makeSpan('1080p'), makeSpan('Upscaled')] });
    const target = makeTargetInsideMenuItem(menuItem);

    const label = resolveFlowDownloadMenuItemLabel(target);
    assert.equal(label.menuItem, menuItem);
    assert.equal(label.resolution, '1080p');
    assert.equal(label.qualityTag, 'Upscaled');
});

test('resolveFlowDownloadMenuItemLabel should return null when the target is not inside a menu item', () => {
    const target = { closest: () => null };
    assert.equal(resolveFlowDownloadMenuItemLabel(target), null);
});

test('resolveFlowDownloadMenuItemLabel should return null when fewer than two spans are present', () => {
    const menuItem = makeMenuItem({ spans: [makeSpan('1080p')] });
    const target = makeTargetInsideMenuItem(menuItem);
    assert.equal(resolveFlowDownloadMenuItemLabel(target), null);
});

test('isFlowUpscaledDownloadMenuItemTarget should accept the confirmed "1080p / Upscaled" video item', () => {
    const menuItem = makeMenuItem({
        spans: [makeSpan('1080p'), makeSpan('Upscaled')],
        ariaDisabled: 'false'
    });
    assert.equal(isFlowUpscaledDownloadMenuItemTarget(makeTargetInsideMenuItem(menuItem)), true);
});

test('isFlowUpscaledDownloadMenuItemTarget should accept the confirmed "2K / Upscaled" image item', () => {
    const menuItem = makeMenuItem({
        spans: [makeSpan('2K'), makeSpan('Upscaled')],
        ariaDisabled: 'false'
    });
    assert.equal(isFlowUpscaledDownloadMenuItemTarget(makeTargetInsideMenuItem(menuItem)), true);
});

test('isFlowUpscaledDownloadMenuItemTarget should reject sibling non-upscaled resolution options', () => {
    const originalSize = makeMenuItem({ spans: [makeSpan('720p'), makeSpan('Original Size')] });
    const animatedGif = makeMenuItem({ spans: [makeSpan('270p'), makeSpan('Animated GIF')] });
    assert.equal(isFlowUpscaledDownloadMenuItemTarget(makeTargetInsideMenuItem(originalSize)), false);
    assert.equal(isFlowUpscaledDownloadMenuItemTarget(makeTargetInsideMenuItem(animatedGif)), false);
});

test('isFlowUpscaledDownloadMenuItemTarget should reject the locked/paywalled "4K / Upscaled (+ Upgrade)" item', () => {
    const lockedItem = makeMenuItem({
        spans: [makeSpan('4K'), makeSpan('Upscaled (+ Upgrade)')],
        ariaDisabled: 'true'
    });
    assert.equal(isFlowUpscaledDownloadMenuItemTarget(makeTargetInsideMenuItem(lockedItem)), false);
});

test('isFlowUpscaledDownloadMenuItemTarget should reject a disabled item via the .disabled property too', () => {
    const lockedItem = makeMenuItem({
        spans: [makeSpan('4K'), makeSpan('Upscaled')],
        ariaDisabled: 'false',
        disabled: true
    });
    assert.equal(isFlowUpscaledDownloadMenuItemTarget(makeTargetInsideMenuItem(lockedItem)), false);
});

test('isFlowUpscaledDownloadMenuItemTarget should reject a target outside any menu item', () => {
    assert.equal(isFlowUpscaledDownloadMenuItemTarget({ closest: () => null }), false);
});

test('createFlowUpscaleDownloadIntentGate should not report intent before arming', () => {
    const gate = createFlowUpscaleDownloadIntentGate({ now: () => 0 });
    assert.equal(gate.hasRecentIntent(), false);
});

test('createFlowUpscaleDownloadIntentGate should report intent immediately after arming', () => {
    let currentTime = 1000;
    const gate = createFlowUpscaleDownloadIntentGate({ now: () => currentTime, windowMs: 5000 });
    gate.arm();
    assert.equal(gate.hasRecentIntent(), true);
});

test('createFlowUpscaleDownloadIntentGate should expire after windowMs with no refresh', () => {
    let currentTime = 0;
    const gate = createFlowUpscaleDownloadIntentGate({ now: () => currentTime, windowMs: 1000 });
    gate.arm();
    currentTime = 1001;
    assert.equal(gate.hasRecentIntent(), false);
});

test('createFlowUpscaleDownloadIntentGate refresh should extend an already-armed window', () => {
    let currentTime = 0;
    const gate = createFlowUpscaleDownloadIntentGate({ now: () => currentTime, windowMs: 1000 });
    gate.arm();
    currentTime = 900;
    gate.refresh(); // extends expiry to 900 + 1000 = 1900
    currentTime = 1500;
    assert.equal(gate.hasRecentIntent(), true, 'window should have been extended by refresh()');
    currentTime = 1901;
    assert.equal(gate.hasRecentIntent(), false);
});

test('createFlowUpscaleDownloadIntentGate refresh should be a no-op before arming', () => {
    let currentTime = 0;
    const gate = createFlowUpscaleDownloadIntentGate({ now: () => currentTime, windowMs: 1000 });
    gate.refresh();
    assert.equal(gate.hasRecentIntent(), false);
});

test('createFlowUpscaleDownloadIntentGate release should immediately clear intent', () => {
    let currentTime = 0;
    const gate = createFlowUpscaleDownloadIntentGate({ now: () => currentTime, windowMs: 1000 });
    gate.arm();
    gate.release();
    assert.equal(gate.hasRecentIntent(), false);
});
