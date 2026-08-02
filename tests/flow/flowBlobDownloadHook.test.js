import test from 'node:test';
import assert from 'node:assert/strict';

import {
    findDownloadAnchorFromEventTarget,
    createFlowBlobDownloadClickInterceptor,
    createFlowObjectUrlRegistry,
    installFlowAnchorClickPatch
} from '../../src/flow/flowBlobDownloadHook.js';

const BLOB_URL = 'blob:https://labs.google/6d16c0ca-6dc6-416e-9e25-1f61f6d7b183';

function makeAnchor({ href = BLOB_URL, download = 'flow-image.png' } = {}) {
    const attributes = { href, download };
    return {
        getAttribute: (name) => attributes[name] ?? null,
        set href(value) { attributes.href = value; },
        get href() { return attributes.href; },
        set download(value) { attributes.download = value; },
        get download() { return attributes.download; },
        clickCount: 0,
        click() { this.clickCount += 1; },
        remove() { this.removed = true; }
    };
}

function makeEvent(anchor) {
    let defaultPrevented = false;
    let propagationStopped = false;
    return {
        target: {
            closest: (selector) => (selector === 'a[href]' ? anchor : null)
        },
        preventDefault() { defaultPrevented = true; },
        stopPropagation() { propagationStopped = true; },
        get defaultPrevented() { return defaultPrevented; },
        get propagationStopped() { return propagationStopped; }
    };
}

function makeHarness({ processBlob, fetchImpl } = {}) {
    const createdAnchors = [];
    const documentRef = {
        createElement: () => {
            const anchor = makeAnchor({ href: '', download: '' });
            createdAnchors.push(anchor);
            return anchor;
        },
        body: {
            appendChild() {},
            removeChild() {}
        }
    };
    const revoked = [];
    return {
        createdAnchors,
        revoked,
        interceptor: createFlowBlobDownloadClickInterceptor({
            processBlob: processBlob || (async (blob) => blob),
            fetchImpl: fetchImpl || (async () => new Response(new Blob(['original'], { type: 'image/png' }))),
            documentRef,
            createObjectURL: () => 'blob:https://labs.google/processed',
            revokeObjectURL: (url) => revoked.push(url),
            logger: { warn: () => {}, log: () => {} }
        })
    };
}

test('findDownloadAnchorFromEventTarget should find an ancestor anchor with a blob: href', () => {
    const anchor = makeAnchor();
    const target = { closest: (selector) => (selector === 'a[href]' ? anchor : null) };
    assert.equal(findDownloadAnchorFromEventTarget(target), anchor);
});

test('findDownloadAnchorFromEventTarget should ignore anchors with a normal http href', () => {
    const anchor = makeAnchor({ href: 'https://labs.google/fx/tools/flow' });
    const target = { closest: () => anchor };
    assert.equal(findDownloadAnchorFromEventTarget(target), null);
});

test('findDownloadAnchorFromEventTarget should return null when there is no anchor ancestor', () => {
    assert.equal(findDownloadAnchorFromEventTarget({ closest: () => null }), null);
    assert.equal(findDownloadAnchorFromEventTarget(null), null);
});

test('interceptor should prevent the native download and re-issue it with the processed blob', async () => {
    const processedBlob = new Blob(['processed'], { type: 'image/png' });
    const harness = makeHarness({ processBlob: async () => processedBlob });
    const anchor = makeAnchor();
    const event = makeEvent(anchor);

    const handled = await harness.interceptor(event);

    assert.equal(handled, true);
    assert.equal(event.defaultPrevented, true, 'the native blob download must be cancelled');
    assert.equal(harness.createdAnchors.length, 1, 'a replacement download anchor should be created');
    assert.equal(harness.createdAnchors[0].clickCount, 1);
    assert.equal(harness.createdAnchors[0].download, 'flow-image.png', 'the original filename should be preserved');
});

test('interceptor should not stop propagation, so the page\'s own click handlers still run', async () => {
    const harness = makeHarness();
    const event = makeEvent(makeAnchor());

    await harness.interceptor(event);

    assert.equal(event.propagationStopped, false);
});

test('interceptor should pass the resolved mediaKind and filename to processBlob', async () => {
    let seenContext = null;
    const harness = makeHarness({
        processBlob: async (blob, context) => {
            seenContext = context;
            return blob;
        },
        fetchImpl: async () => new Response(new Blob(['bytes'], { type: 'video/mp4' }))
    });

    await harness.interceptor(makeEvent(makeAnchor({ download: 'clip.mp4' })));

    assert.deepEqual(seenContext, { mediaKind: 'video', fileName: 'clip.mp4' });
});

test('interceptor should save the original blob when processing throws', async () => {
    const harness = makeHarness({
        processBlob: async () => { throw new Error('engine exploded'); }
    });

    const handled = await harness.interceptor(makeEvent(makeAnchor()));

    assert.equal(handled, true);
    assert.equal(harness.createdAnchors.length, 1, 'the original file must still be saved');
});

test('interceptor should re-click the original anchor when the blob cannot be read', async () => {
    const harness = makeHarness({
        fetchImpl: async () => { throw new Error('blob revoked'); }
    });
    const anchor = makeAnchor();

    const handled = await harness.interceptor(makeEvent(anchor));

    assert.equal(handled, true);
    assert.equal(anchor.clickCount, 1, 'falls back to letting the original download proceed');
    assert.equal(harness.createdAnchors.length, 0);
});

test('interceptor should ignore clicks it re-issued itself, so it cannot loop', async () => {
    const harness = makeHarness();
    await harness.interceptor(makeEvent(makeAnchor()));

    const selfIssued = harness.createdAnchors[0];
    const handled = await harness.interceptor(makeEvent(selfIssued));

    assert.equal(handled, false, 'the replacement anchor must not be re-intercepted');
    assert.equal(harness.createdAnchors.length, 1);
});

test('interceptor should ignore clicks that are not on a blob-backed anchor', async () => {
    const harness = makeHarness();
    const event = makeEvent(makeAnchor({ href: 'https://labs.google/fx/tools/flow' }));

    const handled = await harness.interceptor(event);

    assert.equal(handled, false);
    assert.equal(event.defaultPrevented, false, 'unrelated clicks must not be cancelled');
});

test('interceptor should revoke the object URL it created', async () => {
    const harness = makeHarness();
    await harness.interceptor(makeEvent(makeAnchor()));
    assert.deepEqual(harness.revoked, ['blob:https://labs.google/processed']);
});

test('createFlowBlobDownloadClickInterceptor should validate its required dependencies', () => {
    assert.throws(() => createFlowBlobDownloadClickInterceptor({ fetchImpl: async () => {} }), TypeError);
    assert.throws(() => createFlowBlobDownloadClickInterceptor({ processBlob: async () => {} }), TypeError);
});

test('interceptor should prefer a retained blob over re-fetching the (possibly revoked) URL', async () => {
    const retained = new Blob(['retained-bytes'], { type: 'image/png' });
    let fetchCalled = false;
    const harness = makeHarness({
        fetchImpl: async () => {
            fetchCalled = true;
            throw new Error('blob URL already revoked');
        }
    });
    const interceptor = createFlowBlobDownloadClickInterceptor({
        processBlob: async (blob) => blob,
        fetchImpl: async () => { fetchCalled = true; throw new Error('revoked'); },
        documentRef: { createElement: () => makeAnchor({ href: '', download: '' }), body: {} },
        createObjectURL: () => 'blob:https://labs.google/processed',
        revokeObjectURL: () => {},
        resolveRetainedBlob: () => retained,
        logger: { warn: () => {}, log: () => {} }
    });

    const anchor = makeAnchor();
    const handled = await interceptor(makeEvent(anchor));

    assert.equal(handled, true);
    assert.equal(fetchCalled, false, 'the retained blob should make re-fetching unnecessary');
    assert.equal(anchor.clickCount, 0, 'no fallback re-click should be needed');
    void harness;
});

test('createFlowObjectUrlRegistry should retain blobs by their object URL', () => {
    let counter = 0;
    const urlApi = {
        createObjectURL: () => `blob:https://labs.google/generated-${++counter}`
    };
    const registry = createFlowObjectUrlRegistry({
        urlApi,
        isBlob: (value) => value?.fakeBlob === true
    });

    const blob = { fakeBlob: true };
    const url = urlApi.createObjectURL(blob);

    assert.equal(registry.get(url), blob);
    assert.equal(registry.get('blob:https://labs.google/never-created'), null);
});

test('createFlowObjectUrlRegistry should retain a blob even after the page revokes its URL', () => {
    const urlApi = {
        createObjectURL: () => 'blob:https://labs.google/retained',
        revokeObjectURL: () => {}
    };
    const registry = createFlowObjectUrlRegistry({
        urlApi,
        isBlob: (value) => value?.fakeBlob === true
    });

    const blob = { fakeBlob: true };
    const url = urlApi.createObjectURL(blob);
    urlApi.revokeObjectURL(url);

    assert.equal(registry.get(url), blob, 'the Blob must outlive its object URL');
});

test('createFlowObjectUrlRegistry should bound how many blobs it retains', () => {
    let counter = 0;
    const urlApi = { createObjectURL: () => `blob:https://labs.google/n-${++counter}` };
    const registry = createFlowObjectUrlRegistry({
        urlApi,
        maxEntries: 2,
        isBlob: (value) => value?.fakeBlob === true
    });

    const first = urlApi.createObjectURL({ fakeBlob: true });
    urlApi.createObjectURL({ fakeBlob: true });
    urlApi.createObjectURL({ fakeBlob: true });

    assert.equal(registry.size, 2);
    assert.equal(registry.get(first), null, 'the oldest entry should have been evicted');
});

test('createFlowObjectUrlRegistry should restore the original createObjectURL on dispose', () => {
    const originalCreateObjectURL = () => 'blob:https://labs.google/original';
    const urlApi = { createObjectURL: originalCreateObjectURL };
    const registry = createFlowObjectUrlRegistry({ urlApi, isBlob: () => false });

    assert.notEqual(urlApi.createObjectURL, originalCreateObjectURL);
    registry.dispose();
    assert.equal(urlApi.createObjectURL, originalCreateObjectURL);
});

function makeAnchorClassWindow() {
    const clicked = [];
    class FakeAnchor {
        click() { clicked.push(this); }
    }
    return { targetWindow: { HTMLAnchorElement: FakeAnchor }, FakeAnchor, clicked };
}

test('installFlowAnchorClickPatch should suppress the original click when the handler takes over', () => {
    const { targetWindow, FakeAnchor, clicked } = makeAnchorClassWindow();
    installFlowAnchorClickPatch(targetWindow, { handleAnchor: () => true });

    const anchor = new FakeAnchor();
    anchor.click();

    assert.equal(clicked.length, 0, 'the native click must not run when we take over');
});

test('installFlowAnchorClickPatch should let the original click proceed when not taking over', () => {
    const { targetWindow, FakeAnchor, clicked } = makeAnchorClassWindow();
    installFlowAnchorClickPatch(targetWindow, { handleAnchor: () => false });

    const anchor = new FakeAnchor();
    anchor.click();

    assert.deepEqual(clicked, [anchor]);
});

test('installFlowAnchorClickPatch should let the click proceed if the handler throws', () => {
    const { targetWindow, FakeAnchor, clicked } = makeAnchorClassWindow();
    installFlowAnchorClickPatch(targetWindow, {
        handleAnchor: () => { throw new Error('handler bug'); },
        logger: { warn: () => {} }
    });

    const anchor = new FakeAnchor();
    anchor.click();

    assert.deepEqual(clicked, [anchor], 'a handler bug must never break the page\'s own downloads');
});

test('installFlowAnchorClickPatch should restore the original click on dispose', () => {
    const { targetWindow, FakeAnchor, clicked } = makeAnchorClassWindow();
    const patch = installFlowAnchorClickPatch(targetWindow, { handleAnchor: () => true });
    patch.dispose();

    const anchor = new FakeAnchor();
    anchor.click();

    assert.deepEqual(clicked, [anchor]);
});

test('installFlowAnchorClickPatch should no-op when the window has no HTMLAnchorElement', () => {
    assert.equal(installFlowAnchorClickPatch({}, { handleAnchor: () => true }), null);
});

test('handleAnchorClick should take over a detached blob anchor and ignore non-blob ones', async () => {
    const created = [];
    const interceptor = createFlowBlobDownloadClickInterceptor({
        processBlob: async (blob) => blob,
        fetchImpl: async () => new Response(new Blob(['bytes'], { type: 'image/png' })),
        documentRef: {
            createElement: () => {
                const anchor = makeAnchor({ href: '', download: '' });
                created.push(anchor);
                return anchor;
            },
            body: {}
        },
        createObjectURL: () => 'blob:https://labs.google/processed',
        revokeObjectURL: () => {},
        logger: { warn: () => {}, log: () => {} }
    });

    assert.equal(interceptor.handleAnchorClick(makeAnchor()), true);
    assert.equal(
        interceptor.handleAnchorClick(makeAnchor({ href: 'https://labs.google/fx' })),
        false
    );
});
