// Pixel and naming logic with no browser dependencies, so it can be unit tested.

const WHITE_FLOOR = 230;
const MAX_TINT = 16;
const DARKEST_BACKDROP = 170;
const TARGET_BACKDROP = 245;
const MAX_CAST = 22;
const BACKDROP_SPREAD = 14;
const GAP_TOLERANCE = 5;
const MIN_GAP = 0.0005; // Smaller matches are more likely highlights on the product.

const nearWhite = (d, i) => {
  const r = d[i], g = d[i + 1], b = d[i + 2];
  const lo = Math.min(r, g, b);
  return lo >= WHITE_FLOOR && Math.max(r, g, b) - lo <= MAX_TINT;
};

/**
 * Brightening that turns an even, light grey backdrop into near-white, as a camera's exposure setting would.
 * Returns one factor per channel, or null when the backdrop is coloured, dark, uneven or already near-white.
 */
export function backdropGain(data, w, h) {
  const edge = [];
  for (let x = 0; x < w; x++) edge.push(x, (h - 1) * w + x);
  for (let y = 1; y < h - 1; y++) edge.push(y * w, y * w + w - 1);
  const middle = [0, 1, 2].map((k) => edge.map((p) => data[p * 4 + k]).sort((a, b) => a - b)[edge.length >> 1]);
  const lo = Math.min(...middle);
  if (lo < DARKEST_BACKDROP || lo >= TARGET_BACKDROP || Math.max(...middle) - lo > MAX_CAST) return null;
  const even = edge.filter((p) => middle.every((m, k) => Math.abs(data[p * 4 + k] - m) <= BACKDROP_SPREAD)).length;
  return even / edge.length >= 0.85 ? middle.map((m) => TARGET_BACKDROP / m) : null;
}

export function brighten(data, gain) {
  for (let i = 0; i < data.length; i += 4) for (let k = 0; k < 3; k++) data[i + k] *= gain[k]; // The array clamps at 255.
}

/** True when at least 80% of the outer edge is close to white. */
export function hasWhiteBackground(data, w, h) {
  let hit = 0, total = 0;
  const test = (x, y) => { total++; if (nearWhite(data, (y * w + x) * 4)) hit++; };
  for (let x = 0; x < w; x++) { test(x, 0); test(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { test(0, y); test(w - 1, y); }
  return hit / total >= 0.8;
}

/**
 * Marks the background: near-white pixels that connect to the edge. With `backdrop`, also marks
 * enclosed gaps of that same colour, such as the hole in a mug handle.
 */
export function backgroundMask(data, w, h, backdrop = null) {
  const mask = new Uint8Array(w * h);
  const queue = new Int32Array(w * h);
  let head = 0, tail = 0;
  const flood = (accept) => {
    const push = (p) => {
      if (!mask[p] && accept(p * 4)) { mask[p] = 1; queue[tail++] = p; }
    };
    while (head < tail) {
      const p = queue[head++], x = p % w;
      if (x > 0) push(p - 1);
      if (x < w - 1) push(p + 1);
      if (p >= w) push(p - w);
      if (p < w * (h - 1)) push(p + w);
    }
  };
  const seed = (p) => {
    if (!mask[p] && nearWhite(data, p * 4)) { mask[p] = 1; queue[tail++] = p; }
  };
  for (let x = 0; x < w; x++) { seed(x); seed((h - 1) * w + x); }
  for (let y = 0; y < h; y++) { seed(y * w); seed(y * w + w - 1); }
  flood((i) => nearWhite(data, i));

  if (backdrop) {
    const same = (i) => nearWhite(data, i) && backdrop.every((c, k) => Math.abs(data[i + k] - c) <= GAP_TOLERANCE);
    const smallest = w * h * MIN_GAP;
    for (let p = 0; p < mask.length; p++) {
      if (mask[p] || !same(p * 4)) continue;
      const start = tail;
      mask[p] = 1;
      queue[tail++] = p;
      flood(same);
      // 2 keeps a rejected patch from being searched again.
      if (tail - start < smallest) for (let q = start; q < tail; q++) mask[queue[q]] = 2;
    }
    for (let p = 0; p < mask.length; p++) if (mask[p] === 2) mask[p] = 0;
  }
  return mask;
}

/** Average colour of the near-white pixels along the edge. */
export function backdropColour(data, w, h) {
  const sum = [0, 0, 0];
  let n = 0;
  const add = (x, y) => {
    const i = (y * w + x) * 4;
    if (!nearWhite(data, i)) return;
    for (let k = 0; k < 3; k++) sum[k] += data[i + k];
    n++;
  };
  for (let x = 0; x < w; x++) { add(x, 0); add(x, h - 1); }
  for (let y = 1; y < h - 1; y++) { add(0, y); add(w - 1, y); }
  return sum.map((s) => s / n);
}

/** Box around everything that is not background, or null for a blank photo. Ignores single-pixel specks. */
export function contentBounds(mask, w, h) {
  const cols = new Uint32Array(w), rows = new Uint32Array(h);
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) if (!mask[p]) { cols[x]++; rows[y]++; }
  const first = (a) => a.findIndex((n) => n > 1);
  const last = (a) => a.findLastIndex((n) => n > 1);
  const x0 = first(cols), y0 = first(rows);
  if (x0 < 0 || y0 < 0) return null;
  return { x: x0, y: y0, w: last(cols) - x0 + 1, h: last(rows) - y0 + 1 };
}

const ease = (t) => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/**
 * Turns the background pure white. Anything as light as the backdrop goes straight to white. Slightly
 * darker background next to the product is its soft shadow, so that part fades out instead of ending in a hard line.
 */
export function whiten(data, mask, w, h, backdrop) {
  const reach = Math.max(2, Math.round(Math.max(w, h) * 0.03));
  const away = new Uint16Array(mask.length); // Steps from the product, up to `reach`. 0 means not reached.
  let edge = [];
  const visit = (p, next, d) => { if (mask[p] && !away[p]) { away[p] = d; next.push(p); } };
  for (let p = 0; p < mask.length; p++) if (!mask[p]) edge.push(p);
  for (let d = 1; d <= reach && edge.length; d++) {
    const next = [];
    for (const p of edge) {
      const x = p % w;
      if (x > 0) visit(p - 1, next, d);
      if (x < w - 1) visit(p + 1, next, d);
      if (p >= w) visit(p - w, next, d);
      if (p < w * (h - 1)) visit(p + w, next, d);
    }
    edge = next;
  }
  const light = Math.max(WHITE_FLOOR + 1, Math.min(...backdrop) - 6);
  for (let p = 0, i = 0; p < mask.length; p++, i += 4) {
    if (!mask[p]) continue;
    const lo = Math.min(data[i], data[i + 1], data[i + 2]);
    const amount = away[p] ? Math.max(ease(away[p] / reach), ease((lo - WHITE_FLOOR) / (light - WHITE_FLOOR))) : 1;
    for (let k = 0; k < 3; k++) data[i + k] += (255 - data[i + k]) * amount;
    data[i + 3] = 255;
  }
}

/** Marks grey left behind by the cleaning: light, colourless pixels that fade gradually from white. A product starts with a sharp step. */
function leftoverMask(data, w, h) {
  const n = w * h, light = new Float32Array(n), grey = new Uint8Array(n);
  for (let y = 0, p = 0; y < h; y++) for (let x = 0; x < w; x++, p++) {
    const sum = [0, 0, 0]; // Averaged over 3 x 3 pixels, so photo grain does not look like steps.
    let count = 0;
    for (let v = Math.max(0, y - 1); v <= Math.min(h - 1, y + 1); v++) for (let u = Math.max(0, x - 1); u <= Math.min(w - 1, x + 1); u++) {
      for (let k = 0; k < 3; k++) sum[k] += data[(v * w + u) * 4 + k];
      count++;
    }
    light[p] = Math.min(...sum) / count;
    grey[p] = light[p] >= 150 && Math.max(...sum) / count - light[p] <= 18 ? 1 : 0;
  }
  const mask = new Uint8Array(n), queue = new Int32Array(n);
  let head = 0, tail = 0;
  for (let p = 0; p < n; p++) if (light[p] >= 254) { mask[p] = 1; queue[tail++] = p; }
  while (head < tail) {
    const p = queue[head++], x = p % w;
    const visit = (q) => { if (!mask[q] && grey[q] && Math.abs(light[q] - light[p]) <= 5) { mask[q] = 1; queue[tail++] = q; } };
    if (x > 0) visit(p - 1);
    if (x < w - 1) visit(p + 1);
    if (p >= w) visit(p - w);
    if (p < n - w) visit(p + w);
  }
  for (let p = 0; p < n; p++) if (light[p] >= 250) mask[p] = 0;
  return mask;
}

/**
 * True when a cleaned photo still shows grey a seller would notice: a shadow cut off in a straight line
 * where the photo ended, or grey well away from the product. A soft shadow at its base is fine.
 * `photo` is where the photo sits on the canvas. Tuned on images about 800 pixels wide.
 */
export function greyLeft(data, w, h, photo) {
  const mask = leftoverMask(data, w, h), n = w * h, side = Math.max(w, h);
  const x0 = Math.max(0, photo.x), y0 = Math.max(0, photo.y);
  const x1 = Math.min(w, photo.x + photo.w) - 1, y1 = Math.min(h, photo.y + photo.h) - 1;
  let cut = 0;
  for (let p = 0; p < n; p++) {
    if (!mask[p]) continue;
    const x = p % w, y = (p - x) / w;
    if (x - x0 === 3 || x1 - x === 3 || y - y0 === 3 || y1 - y === 3) cut++;
  }
  if (cut > side * 0.015) return true;

  const reached = new Uint8Array(n);
  let edge = [];
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    let solid = 0; // Most of the 3 x 3 around it must be product, so specks do not count.
    for (let v = y - 1; v <= y + 1; v++) for (let u = x - 1; u <= x + 1; u++) {
      const q = v * w + u;
      if (!mask[q] && Math.min(data[q * 4], data[q * 4 + 1], data[q * 4 + 2]) < 235) solid++;
    }
    if (solid >= 7) { reached[y * w + x] = 1; edge.push(y * w + x); }
  }
  for (let d = 0; d < side * 0.13 && edge.length; d++) {
    const next = [];
    const visit = (q) => { if (!reached[q]) { reached[q] = 1; next.push(q); } };
    for (const p of edge) {
      const x = p % w;
      if (x > 0) visit(p - 1);
      if (x < w - 1) visit(p + 1);
      if (p >= w) visit(p - w);
      if (p < n - w) visit(p + w);
    }
    edge = next;
  }
  let far = 0;
  for (let p = 0; p < n; p++) if (mask[p] && !reached[p]) far++;
  return far > n * 0.01;
}

/** Works out the output canvas and where the photo goes. Never enlarges the photo. */
export function layout(source, bounds, preset) {
  if (!bounds) {
    const scale = Math.min(1, preset.size / Math.max(source.w, source.h));
    const w = Math.max(1, Math.round(source.w * scale)), h = Math.max(1, Math.round(source.h * scale));
    return { w, h, crop: { x: 0, y: 0, w: source.w, h: source.h }, at: { x: 0, y: 0, w, h } };
  }
  const longest = Math.max(bounds.w, bounds.h);
  const side = Math.min(preset.size, Math.max(1, Math.floor(longest / preset.fill)));
  const scale = Math.min(1, (side * preset.fill) / longest);
  // Take a little of the photo around the product too, so a soft shadow is not cut off.
  const extra = Math.min(longest * 0.04, (side - longest * scale) / 2 / scale);
  const x0 = Math.max(0, Math.floor(bounds.x - extra)), y0 = Math.max(0, Math.floor(bounds.y - extra));
  const crop = { x: x0, y: y0,
    w: Math.min(source.w, Math.ceil(bounds.x + bounds.w + extra)) - x0,
    h: Math.min(source.h, Math.ceil(bounds.y + bounds.h + extra)) - y0 };
  const left = (side - bounds.w * scale) / 2 - (bounds.x - x0) * scale;
  const top = (side - bounds.h * scale) / 2 - (bounds.y - y0) * scale;
  return { w: side, h: side, crop,
    at: { x: Math.round(left), y: Math.round(top), w: Math.max(1, Math.round(crop.w * scale)), h: Math.max(1, Math.round(crop.h * scale)) } };
}

export function verdict({ w, h, bytes, white, limit, shrunk = false, brightened = false, greyLeft = false }, preset) {
  const longest = Math.max(w, h), shortest = Math.min(w, h);
  const measured = preset.id === 'etsy' ? shortest : longest;
  if (bytes > limit) return { level: 'fail', text: `Can't get under ${formatBytes(limit)}` };
  if (measured < preset.min) return { level: 'fail', text: `Too small. ${preset.name} needs ${preset.min} px` };
  if (preset.needsWhite && !white) return { level: 'warn', text: 'Main image needs a white background' };
  if (greyLeft) return { level: 'warn', text: 'Possible grey in the background. Check it' };
  if (brightened) return { level: 'warn', text: 'Grey background brightened. Check the edges' };
  if (longest < preset.good && shrunk) return { level: 'warn', text: `Made smaller to stay under ${formatBytes(limit)}` };
  if (longest < preset.good) return { level: 'warn', text: `Original is small. ${preset.good} px or more is better` };
  return { level: 'ok', text: 'Ready to upload' };
}

export function formatBytes(n) {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n % 1_000_000 ? 1 : 0)} MB`;
  return `${Math.max(1, Math.round(n / 1000))} KB`;
}

const cleanName = (s) => s.replace(/\.[^.]+$/, '').replace(/[\\/:*?"<>|\x00-\x1f]+/g, '-').replace(/^[.\s]+|[.\s]+$/g, '') || 'photo';

/** Returns a name not in `used`, and records it. Compared without case, as Windows and macOS do. */
export function outputName(source, preset, w, h, used) {
  const base = `${cleanName(source)}_${preset.id}_${w}x${h}`;
  let name = `${base}.jpg`;
  for (let n = 2; used.has(name.toLowerCase()); n++) name = `${base}-${n}.jpg`;
  used.add(name.toLowerCase());
  return name;
}
