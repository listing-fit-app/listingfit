import { backdropColour, backdropGain, backgroundMask, brighten, contentBounds, greyLeft, hasWhiteBackground, layout, verdict, whiten } from './core.js';

const SCAN = 800;
const NOTICEABLE_GAIN = 1.06; // Less than this is an ordinary off-white backdrop.

const surface = (w, h) => {
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  return { canvas, ctx };
};

/** Halves in steps before the final draw, which keeps fine detail that one big reduction loses. */
function draw(ctx, image, crop, at) {
  let src = image, from = crop;
  while (from.w > at.w * 2 && from.h > at.h * 2) {
    const w = Math.ceil(from.w / 2), h = Math.ceil(from.h / 2);
    const step = surface(w, h);
    step.ctx.drawImage(src, from.x, from.y, from.w, from.h, 0, 0, w, h);
    src = step.canvas;
    from = { x: 0, y: 0, w, h };
  }
  ctx.drawImage(src, from.x, from.y, from.w, from.h, at.x, at.y, at.w, at.h);
}

function scan(image, clean) {
  const scale = Math.min(1, SCAN / Math.max(image.width, image.height));
  const w = Math.max(1, Math.round(image.width * scale)), h = Math.max(1, Math.round(image.height * scale));
  const { ctx } = surface(w, h);
  draw(ctx, image, { x: 0, y: 0, w: image.width, h: image.height }, { x: 0, y: 0, w, h });
  const { data } = ctx.getImageData(0, 0, w, h);
  const gain = clean ? backdropGain(data, w, h) : null;
  if (gain) brighten(data, gain);
  if (!hasWhiteBackground(data, w, h)) return { white: false, bounds: null };
  const box = contentBounds(backgroundMask(data, w, h), w, h);
  if (!box) return { white: false, bounds: null };
  const backdrop = backdropColour(data, w, h);
  const x = Math.max(0, Math.floor((box.x - 1) / scale)), y = Math.max(0, Math.floor((box.y - 1) / scale));
  return {
    white: true,
    backdrop,
    gain,
    bounds: {
      x, y,
      w: Math.min(image.width, Math.ceil((box.x + box.w + 1) / scale)) - x,
      h: Math.min(image.height, Math.ceil((box.y + box.h + 1) / scale)) - y
    }
  };
}

const encode = (canvas, quality) => canvas.convertToBlob({ type: 'image/jpeg', quality });

/** Highest quality that fits the limit, or null if even the lowest acceptable one does not. */
async function fitQuality(canvas, limit) {
  const best = await encode(canvas, 0.92);
  if (best.size <= limit) return best;
  let lo = 0.5, hi = 0.92, fit = await encode(canvas, lo);
  if (fit.size > limit) return null;
  for (let i = 0; i < 6; i++) {
    const mid = (lo + hi) / 2, blob = await encode(canvas, mid);
    if (blob.size <= limit) { lo = mid; fit = blob; } else hi = mid;
  }
  return fit;
}

/** Checks a cleaned canvas at the size the check was tuned for. */
function hasGreyLeft(canvas, at) {
  const scale = Math.min(1, SCAN / Math.max(canvas.width, canvas.height));
  const w = Math.max(1, Math.round(canvas.width * scale)), h = Math.max(1, Math.round(canvas.height * scale));
  const { ctx } = surface(w, h);
  draw(ctx, canvas, { x: 0, y: 0, w: canvas.width, h: canvas.height }, { x: 0, y: 0, w, h });
  const photo = Object.fromEntries(Object.entries(at).map(([k, v]) => [k, Math.round(v * scale)]));
  return greyLeft(ctx.getImageData(0, 0, w, h).data, w, h, photo);
}

async function render(image, found, preset, options) {
  const limit = Math.min(options.maxBytes || Infinity, preset.maxBytes);
  let size = preset.size;
  for (;;) {
    const plan = layout({ w: image.width, h: image.height }, found.bounds, { ...preset, size });
    const { canvas, ctx } = surface(plan.w, plan.h);
    draw(ctx, image, plan.crop, plan.at);
    if (found.white && options.whiten) {
      const pixels = ctx.getImageData(0, 0, plan.w, plan.h);
      if (found.gain) brighten(pixels.data, found.gain);
      whiten(pixels.data, backgroundMask(pixels.data, plan.w, plan.h, found.backdrop), plan.w, plan.h, found.backdrop);
      ctx.putImageData(pixels, 0, 0);
    }
    const longest = Math.max(plan.w, plan.h);
    const next = Math.floor(longest * 0.85);
    let blob = await fitQuality(canvas, limit);
    if (!blob && next < preset.min) blob = await encode(canvas, 0.5);
    if (blob) {
      const facts = { w: plan.w, h: plan.h, bytes: blob.size, white: found.white && options.whiten, limit, shrunk: size < preset.size, brightened: Boolean(found.gain) && Math.max(...found.gain) > NOTICEABLE_GAIN,
        greyLeft: found.white && options.whiten && hasGreyLeft(canvas, plan.at) };
      return { blob, w: plan.w, h: plan.h, framed: Boolean(found.bounds), ...verdict(facts, preset) };
    }
    size = next;
  }
}

self.onmessage = async ({ data: { id, file, presets, options } }) => {
  let image;
  try {
    image = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    const heic = /\.hei[cf]$/i.test(file.name);
    self.postMessage({ id, error: heic ? "Your browser can't open HEIC. Export it as JPG first." : "This file isn't a photo your browser can open." });
    return;
  }
  try {
    const found = scan(image, options.whiten);
    const outputs = [];
    for (const preset of presets) outputs.push({ preset: preset.id, ...(await render(image, found, preset, options)) });
    self.postMessage({ id, outputs, source: { w: image.width, h: image.height } });
  } catch {
    self.postMessage({ id, error: 'This photo is too large for the memory available. Close some tabs or use a smaller copy.' });
  } finally {
    image.close();
  }
};
