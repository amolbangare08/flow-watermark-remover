// Google Flow anchors its watermark differently from Gemini, and deliberately does
// NOT live in src/core/geminiSizeCatalog.js.
//
// Why separate: Flow reuses Gemini's own output dimensions (e.g. 2752x1536 is
// Gemini's 2K 16:9 size) but puts a small diamond at a ~86px margin instead of
// Gemini's 96px mark at a 64px margin. Adding Flow's anchor to the shared catalog
// was tried and measurably broke Gemini: it fails
//   tests/core/... "should keep 2752x1536 official 2K sample on the canonical 96px anchor"
// because the Flow candidate steals the dimension from Gemini's canonical anchor.
// Keeping Flow anchors in their own table means Gemini behaviour is untouched.
//
// Evidence (AGENTS.md "Data-Driven Watermark Investigation"): derived from two real
// Flow "Download upscaled 2K" downloads of the same 2752x1536 scene. The diamond's
// intensity-weighted centroid sits 113.74px from the right edge and 113.59px from
// the bottom. A joint sweep over logo size, +/-3px position offset and alpha gain,
// scored by mean luminance deviation from the local background across the mark area,
// settled on size 54 @ margin 86 with gain 0.60 (meanDev 3.42 against a background
// luminance of 6.4).
//
// alphaGain is well below 1 on purpose: Flow's mark is fainter than the Gemini
// template it is being matched against (measured core alpha ~0.3). At the engine's
// usual 0.85 the inverse solve overshoots and leaves a *dark* diamond instead of a
// bright one -- confirmed visually on the sample.
//
// Only this exact dimension is confirmed. Anything else returns null so the caller
// falls back to the normal Gemini engine path rather than guessing.

const FLOW_WATERMARK_ANCHORS_BY_SIZE = Object.freeze({
  '2752x1536': Object.freeze({
    logoSize: 54,
    marginRight: 86,
    marginBottom: 86,
    alphaGain: 0.6,
    evidence: '2 real Flow 2K downloads, 2026-08-02'
  })
});

export function resolveFlowWatermarkAnchor(width, height) {
  const key = `${Math.round(width)}x${Math.round(height)}`;
  return FLOW_WATERMARK_ANCHORS_BY_SIZE[key] ?? null;
}

export function calculateFlowWatermarkPosition(width, height, anchor) {
  if (!anchor) return null;
  const x = Math.round(width) - anchor.marginRight - anchor.logoSize;
  const y = Math.round(height) - anchor.marginBottom - anchor.logoSize;
  if (x < 0 || y < 0) return null;
  return { x, y, width: anchor.logoSize, height: anchor.logoSize };
}

export function listKnownFlowWatermarkDimensions() {
  return Object.keys(FLOW_WATERMARK_ANCHORS_BY_SIZE);
}
