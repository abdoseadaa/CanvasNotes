'use strict';

// What an image or sticker request looks like and what it costs. ai.js sends it
// and keeps the usage. No imports: tools/test-pictures.mjs loads it.
//
// Two ways to make one: 'draw' (ai-tasks/draw.js), where the chosen text model
// writes a drawing as SVG, and OpenAI's image models, for real pictures.

const SHAPES = { square: { w: 1024, h: 1024 }, wide: { w: 1536, h: 1024 }, tall: { w: 1024, h: 1536 } };
const QUALITIES = ['low', 'medium', 'high'];
const MAX_PROMPT = 4000;
const MAX_COUNT = 4;
const MAX_SOURCE = 14e6; // base64 characters; the API takes a data URL of up to 20 MB
const DEFAULT_MODEL = 'gpt-image-2.6-flare';

const LOOKS = {
  photo: 'a realistic photo with natural light',
  illustration: 'a modern editorial illustration with clean shapes and a limited, harmonious palette',
  watercolor: 'a soft watercolor painting on paper',
  '3d': 'a soft 3D render with rounded shapes, matte materials and studio light',
  line: 'a clean line drawing with even strokes and very little color',
  pixel: 'pixel art with a small palette and crisp square pixels',
  cute: 'cute kawaii style, big head, tiny features, soft rounded shapes and pastel colors',
  cartoon: 'a bold cartoon with thick outlines, bright flat colors and an expressive face',
  flat: 'flat vector style with simple shapes and a few bright colors, no outlines',
  emoji: 'a glossy emoji: one simple, instantly readable symbol with soft shading',
  retro: 'a retro 1970s badge style with warm, slightly faded colors',
};
const look = (key) => (Object.hasOwn(LOOKS, key) ? LOOKS[key] : '');
const shapeOf = (key) => (Object.hasOwn(SHAPES, key) ? key : 'square');

// USD per million tokens (OpenAI's price list, December 2026), and output tokens
// per picture for [square, wide or tall], for the estimate shown beforehand.
const RATE = { text: 5, image: 8, out: 30 };
const TOKENS = {
  '2.5': { low: [196, 158], medium: [439, 343], high: [1756, 1372] },
  '2.6': { low: [824, 664], medium: [1449, 1132], high: [1756, 1372] },
};
const SOURCE_TOKENS = 1500; // about what a picture to change adds

const tokensFor = (model) => TOKENS[(/^gpt-image-(\d+\.\d+)/.exec(model) || [])[1]] || TOKENS['2.6'];

/** Estimated USD for one picture. */
function estimate(model, { quality, shape, source }) {
  const row = tokensFor(model)[QUALITIES.includes(quality) ? quality : 'medium'];
  return (row[shapeOf(shape) === 'square' ? 0 : 1] * RATE.out + (source ? SOURCE_TOKENS * RATE.image : 0)) / 1e6;
}

/** What it really cost, from the usage in the answer. */
function costOf(usage) {
  const u = usage || {};
  const d = u.input_tokens_details || {};
  const image = d.image_tokens || 0;
  const text = d.text_tokens ?? Math.max(0, (u.input_tokens || 0) - image);
  return (text * RATE.text + image * RATE.image + (u.output_tokens || 0) * RATE.out) / 1e6;
}

/** Image models worth offering: current ones that can leave the background clear, without the dated copies. */
const pictureModels = (ids) => ids.filter((id) => {
  const v = /^gpt-image-(\d+(?:\.\d+)?)(?!.*\d{4}-\d{2}-\d{2}$)/.exec(id);
  return v && Number(v[1]) >= 2.5;
}).sort((a, b) => (a < b ? 1 : -1));

function promptFor(o) {
  const style = look(o.style);
  const parts = [o.prompt];
  if (o.source) parts.push('Change only what is asked. Keep the subject, the composition and the style the same otherwise.');
  if (style) parts.push(`Style: ${style}.`);
  if (o.kind === 'sticker') {
    parts.push('This is a sticker: one subject, centered and fully visible with a little room around it, that reads well when small. '
      + 'Transparent background, with no scene, frame, border or shadow on the ground. No lettering unless it is asked for.');
  }
  return parts.join('\n\n');
}

/** Checks a request from the page. Returns { path, body, o } for the API; throws an Error with a message for the user. */
function pictureRequest(req, model) {
  const r = req && typeof req === 'object' ? req : {};
  const prompt = String(r.prompt || '').trim().slice(0, MAX_PROMPT);
  if (!prompt) throw new Error('Describe what to create first.');
  let source = null;
  if (r.source) {
    const { mediaType, data } = r.source;
    if (!/^image\/(jpeg|png|webp)$/.test(mediaType) || typeof data !== 'string' || !/^[A-Za-z0-9+/]+=*$/.test(data)) throw new Error('This picture can\'t be changed.');
    if (data.length > MAX_SOURCE) throw new Error('This picture is too large to change.');
    source = `data:${mediaType};base64,${data}`;
  }
  const o = {
    prompt, source,
    kind: r.kind === 'sticker' ? 'sticker' : 'image',
    style: String(r.style || ''),
    shape: shapeOf(r.shape),
    quality: QUALITIES.includes(r.quality) ? r.quality : 'medium',
    count: Math.max(1, Math.min(MAX_COUNT, Math.round(Number(r.count)) || 1)),
  };
  const { w, h } = SHAPES[o.shape];
  const body = {
    model, prompt: promptFor(o), n: o.count, size: `${w}x${h}`, quality: o.quality,
    background: o.kind === 'sticker' ? 'transparent' : 'auto', output_format: 'webp', output_compression: 92,
  };
  if (source) body.images = [{ image_url: source }];
  return { path: source ? 'images/edits' : 'images/generations', body, o };
}

/** The pictures in an answer, as base64 WebP. */
const picturesIn = (body) => (Array.isArray(body && body.data) ? body.data : [])
  .map((d) => d && d.b64_json).filter((s) => typeof s === 'string' && s.length > 100).slice(0, MAX_COUNT);

module.exports = { SHAPES, QUALITIES, DEFAULT_MODEL, look, shapeOf, estimate, costOf, pictureModels, pictureRequest, picturesIn };
