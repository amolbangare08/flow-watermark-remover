import test from 'node:test';
import assert from 'node:assert/strict';

import {
    createFlowProgressOverlay,
    waitForNextPaint
} from '../../src/flow/flowProgressOverlay.js';

function makeFakeElement() {
    const attributes = {};
    return {
        children: [],
        style: {},
        textContent: '',
        attributes,
        setAttribute(name, value) { attributes[name] = value; },
        getAttribute(name) { return attributes[name] ?? null; },
        appendChild(child) { this.children.push(child); return child; },
        remove() { this.removed = true; }
    };
}

function makeFakeDocument({ withShadowDom = true } = {}) {
    const created = [];
    const body = makeFakeElement();
    return {
        created,
        body,
        createElement() {
            const element = makeFakeElement();
            if (withShadowDom) {
                element.attachShadow = () => {
                    const root = makeFakeElement();
                    element.shadowRoot = root;
                    return root;
                };
            }
            created.push(element);
            return element;
        }
    };
}

function makeTimerHarness() {
    const pending = new Map();
    let nextId = 1;
    return {
        pending,
        setTimeoutImpl(fn, ms) {
            const id = nextId++;
            pending.set(id, { fn, ms });
            return id;
        },
        clearTimeoutImpl(id) { pending.delete(id); },
        runAll() {
            for (const { fn } of [...pending.values()]) fn();
            pending.clear();
        }
    };
}

test('createFlowProgressOverlay should mount lazily, not on creation', () => {
    const documentRef = makeFakeDocument();
    createFlowProgressOverlay({ documentRef });
    assert.equal(documentRef.body.children.length, 0, 'nothing should be added to the page until shown');
});

test('createFlowProgressOverlay should mount into the document body on first show', () => {
    const documentRef = makeFakeDocument();
    const overlay = createFlowProgressOverlay({ documentRef });

    overlay.show('Removing watermark…');

    assert.equal(documentRef.body.children.length, 1);
    assert.equal(overlay.currentMessage, 'Removing watermark…');
    assert.equal(overlay.currentTone, 'busy');
});

test('createFlowProgressOverlay should render into a shadow root when available', () => {
    const documentRef = makeFakeDocument({ withShadowDom: true });
    const overlay = createFlowProgressOverlay({ documentRef });
    overlay.show('working');

    const host = documentRef.body.children[0];
    assert.ok(host.shadowRoot, 'the overlay should isolate itself in a shadow root');
    assert.equal(host.children.length, 0, 'content should go in the shadow root, not the host');
});

test('createFlowProgressOverlay should still work without shadow DOM support', () => {
    const documentRef = makeFakeDocument({ withShadowDom: false });
    const overlay = createFlowProgressOverlay({ documentRef });

    overlay.show('working');

    assert.equal(overlay.currentMessage, 'working');
    assert.equal(documentRef.body.children.length, 1);
});

test('createFlowProgressOverlay should reuse the same host across repeated shows', () => {
    const documentRef = makeFakeDocument();
    const overlay = createFlowProgressOverlay({ documentRef });

    overlay.show('first');
    overlay.show('second');

    assert.equal(documentRef.body.children.length, 1, 'must not stack up multiple overlays');
    assert.equal(overlay.currentMessage, 'second');
});

test('finish should set the requested tone and auto-hide after the delay', () => {
    const documentRef = makeFakeDocument();
    const timers = makeTimerHarness();
    const overlay = createFlowProgressOverlay({
        documentRef,
        autoHideMs: 1234,
        setTimeoutImpl: timers.setTimeoutImpl,
        clearTimeoutImpl: timers.clearTimeoutImpl
    });

    overlay.show('working');
    overlay.finish('Watermark removed');

    assert.equal(overlay.currentTone, 'success');
    assert.equal([...timers.pending.values()][0].ms, 1234);

    const host = documentRef.body.children[0];
    assert.notEqual(host.style.display, 'none');
    timers.runAll();
    assert.equal(host.style.display, 'none');
});

test('finish should support an error tone', () => {
    const documentRef = makeFakeDocument();
    const timers = makeTimerHarness();
    const overlay = createFlowProgressOverlay({
        documentRef,
        setTimeoutImpl: timers.setTimeoutImpl,
        clearTimeoutImpl: timers.clearTimeoutImpl
    });

    overlay.finish('Could not process', { tone: 'error' });

    assert.equal(overlay.currentTone, 'error');
    assert.equal(overlay.currentMessage, 'Could not process');
});

test('a new show should cancel a pending auto-hide', () => {
    const documentRef = makeFakeDocument();
    const timers = makeTimerHarness();
    const overlay = createFlowProgressOverlay({
        documentRef,
        setTimeoutImpl: timers.setTimeoutImpl,
        clearTimeoutImpl: timers.clearTimeoutImpl
    });

    overlay.finish('done');
    assert.equal(timers.pending.size, 1);

    overlay.show('working again');
    assert.equal(timers.pending.size, 0, 'the queued hide must be cancelled');

    const host = documentRef.body.children[0];
    timers.runAll();
    assert.notEqual(host.style.display, 'none', 'the overlay should still be visible');
});

test('dispose should remove the host and allow a clean remount', () => {
    const documentRef = makeFakeDocument();
    const overlay = createFlowProgressOverlay({ documentRef });

    overlay.show('working');
    const firstHost = documentRef.body.children[0];
    overlay.dispose();

    assert.equal(firstHost.removed, true);
    assert.equal(overlay.currentMessage, null);

    overlay.show('again');
    assert.equal(documentRef.body.children.length, 2);
});

test('createFlowProgressOverlay should reject a documentRef it cannot use', () => {
    assert.throws(() => createFlowProgressOverlay({ documentRef: {} }), TypeError);
});

test('waitForNextPaint should resolve after two animation frames when available', async () => {
    const calls = [];
    const targetWindow = {
        requestAnimationFrame(callback) {
            calls.push(callback);
            setTimeout(callback, 0);
        }
    };

    await waitForNextPaint(targetWindow);

    assert.equal(calls.length, 2, 'a double rAF is what guarantees a paint happened');
});

test('waitForNextPaint should fall back to a timeout without requestAnimationFrame', async () => {
    await waitForNextPaint({});
});
