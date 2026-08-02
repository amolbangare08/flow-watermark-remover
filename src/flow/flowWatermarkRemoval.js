import { removeWatermark } from '../core/blendModes.js';
import { getEmbeddedAlphaMap } from '../core/embeddedAlphaMaps.js';
import { interpolateAlphaMap } from '../core/adaptiveDetector.js';
import { detectVideoWatermarkFromFrames } from '../video/videoWatermarkDetector.js';

// Flow's image watermark is DETECTED per image, not read from a fixed anchor table.
//
// A fixed anchor was tried first and shipped briefly. It broke on the second real
// sample: two Flow downloads at the SAME 2752x1536 dimensions carried different
// marks -- 48px at an 88px margin on one, 92px at a 148px margin on the other. The
// fixed anchor therefore removed nothing on the second image while stamping a visible
// artifact where it wrongly assumed the mark to be. Flow clearly does not use one
// layout per dimension, so anything hardcoded is wrong for some images.
//
// The diamond detector already in this repo (built for video) locates both layouts
// correctly and confidently when given a candidate grid, so it is reused here on the
// single still image.

const MIN_LOGO_SIZE = 40;
const MAX_LOGO_SIZE = 116;
const LOGO_SIZE_STEP = 4;
const MIN_MARGIN = 60;
const MAX_MARGIN = 200;
const MARGIN_STEP = 4;

const MIN_GAIN = 0.3;
const MAX_GAIN = 2.2;
const GAIN_STEP = 0.05;

export function buildFlowWatermarkCandidates(width, height) {
  const candidates = [];
  for (let size = MIN_LOGO_SIZE; size <= MAX_LOGO_SIZE; size += LOGO_SIZE_STEP) {
    for (let margin = MIN_MARGIN; margin <= MAX_MARGIN; margin += MARGIN_STEP) {
      const x = width - margin - size;
      const y = height - margin - size;
      if (x < 0 || y < 0) continue;
      candidates.push({
        id: `flow-${size}-${margin}`,
        label: `${size}px @${margin}`,
        size,
        width: size,
        height: size,
        marginRight: margin,
        marginBottom: margin,
        x,
        y,
        sourcePriority: 50
      });
    }
  }
  return candidates;
}

function median(values) {
  if (values.length === 0) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.floor(sorted.length / 2)];
}

function luminanceAt(data, width, x, y) {
  const i = (y * width + x) * 4;
  return 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2];
}

/**
 * Brightness of a ring just outside the mark -- the level the cleaned interior
 * should end up matching.
 */
function sampleSurroundingLuminance(imageData, position) {
  const { data, width, height } = imageData;
  const pad = Math.max(8, Math.round(position.width * 0.3));
  const samples = [];
  for (let y = position.y - pad; y < position.y + position.height + pad; y++) {
    if (y < 0 || y >= height) continue;
    for (const x of [
      position.x - pad,
      position.x - pad + 4,
      position.x + position.width + pad - 4,
      position.x + position.width + pad
    ]) {
      if (x < 0 || x >= width) continue;
      samples.push(luminanceAt(data, width, x, y));
    }
  }
  return median(samples);
}

function sampleInteriorLuminance(data, width, position) {
  const inset0 = Math.round(position.width * 0.36);
  const inset1 = Math.round(position.width * 0.64);
  const samples = [];
  for (let y = position.y + inset0; y < position.y + inset1; y++) {
    for (let x = position.x + inset0; x < position.x + inset1; x++) {
      samples.push(luminanceAt(data, width, x, y));
    }
  }
  return median(samples);
}

/**
 * Flow's mark is not a fixed opacity: measured core alpha was ~0.30 on one sample and
 * ~0.49 on another, so a hardcoded gain over- or under-removes depending on the
 * image. This picks the strength whose result best matches the surrounding pixels.
 */
export function estimateFlowAlphaGain(imageData, position, alphaMap) {
  const { data, width, height } = imageData;
  const reference = sampleSurroundingLuminance(imageData, position);

  let best = { alphaGain: 1, deviation: Number.POSITIVE_INFINITY };
  for (let gain = MIN_GAIN; gain <= MAX_GAIN + 1e-9; gain += GAIN_STEP) {
    const probe = new Uint8ClampedArray(data);
    removeWatermark({ data: probe, width, height }, alphaMap, position, { alphaGain: gain });
    const deviation = Math.abs(sampleInteriorLuminance(probe, width, position) - reference);
    if (deviation < best.deviation) {
      best = { alphaGain: gain, deviation };
    }
  }
  return best;
}

export function detectFlowWatermark(imageData) {
  const { data, width, height } = imageData;
  const detection = detectVideoWatermarkFromFrames({
    frames: [{ imageData: { data: new Uint8ClampedArray(data), width, height } }],
    width,
    height,
    candidates: buildFlowWatermarkCandidates(width, height)
  });

  const candidate = detection?.candidate;
  if (!candidate || detection.isConfident !== true) return null;

  return {
    position: {
      x: candidate.x,
      y: candidate.y,
      width: candidate.size,
      height: candidate.size
    },
    logoSize: candidate.size,
    marginRight: candidate.marginRight,
    marginBottom: candidate.marginBottom
  };
}

const MAX_REMOVAL_PASSES = 3;

/**
 * Flow's upscaled downloads carry MORE THAN ONE mark.
 *
 * Confirmed on a real "2K Upscaled" download: the original mark, enlarged by the
 * upscale, sits at 100px @ a 144px margin, and a second freshly-stamped mark sits at
 * 48px @ an 88px margin. Flow's own on-page preview shows only the first, which is why
 * the extra one is easy to miss until it appears in the saved file. Non-upscaled
 * downloads have been seen with just the single small mark.
 *
 * Each detected position is removed at most once. Re-running the detector over an
 * already-cleaned spot keeps "finding" it and removing again, which visibly
 * over-corrects into a dark diamond -- observed when this loop was unguarded.
 */
export function removeAllFlowWatermarksFromImageData(imageData, options = {}) {
    const removals = [];
    const cleaned = [];

    for (let pass = 0; pass < MAX_REMOVAL_PASSES; pass++) {
        const result = removeFlowWatermarkFromImageData(imageData, {
            ...options,
            cleanedRegions: cleaned
        });
        if (!result) break;
        cleaned.push(result.position);
        removals.push(result);
    }

    return removals;
}

/**
 * True when a fresh detection lands on somewhere already cleaned. Compared by
 * overlap rather than exact coordinates: after a mark is removed the detector often
 * re-fires on the same spot at a slightly different size (48px then 44px was observed
 * on a real sample), and removing there a second time visibly over-corrects.
 */
function overlapsCleanedRegion(position, cleanedRegions) {
    if (!Array.isArray(cleanedRegions)) return false;
    const cx = position.x + position.width / 2;
    const cy = position.y + position.height / 2;
    return cleanedRegions.some((region) => {
        const rcx = region.x + region.width / 2;
        const rcy = region.y + region.height / 2;
        const reach = Math.max(region.width, position.width) * 0.75;
        return Math.abs(cx - rcx) < reach && Math.abs(cy - rcy) < reach;
    });
}

/**
 * @returns {{applied: true, position, logoSize, alphaGain, marginRight, marginBottom}|null}
 *          null when no watermark is confidently located -- the caller should then
 *          leave the file untouched rather than guess.
 */
export function removeFlowWatermarkFromImageData(imageData, options = {}) {
  if (!imageData?.width || !imageData?.height || !imageData?.data) return null;

  const detected = detectFlowWatermark(imageData);
  if (!detected) return null;

  // Never clean the same spot twice -- see removeAllFlowWatermarksFromImageData.
  if (overlapsCleanedRegion(detected.position, options.cleanedRegions)) {
    return null;
  }

  // The plain interpolated Gemini map is deliberately used rather than the video
  // variant: the video template peaks at ~0.385 alpha while Flow's still-image mark
  // measured ~0.49, so the video map visibly under-removes on images.
  const base = getEmbeddedAlphaMap(96);
  if (!base) return null;
  const alphaMap = detected.logoSize === 96
    ? new Float32Array(base)
    : interpolateAlphaMap(base, 96, detected.logoSize);
  if (!alphaMap || alphaMap.length !== detected.position.width * detected.position.height) return null;

  const alphaGain = Number.isFinite(options.alphaGain)
    ? options.alphaGain
    : estimateFlowAlphaGain(imageData, detected.position, alphaMap).alphaGain;

  removeWatermark(imageData, alphaMap, detected.position, { alphaGain });

  return {
    applied: true,
    position: detected.position,
    logoSize: detected.logoSize,
    marginRight: detected.marginRight,
    marginBottom: detected.marginBottom,
    alphaGain
  };
}
