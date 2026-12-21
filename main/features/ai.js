'use strict';

// AI actions: format text, turn notes into a checklist, bullet points or a
// table, read images and transcribe voice notes.
//
// Everything that touches a provider runs here in the main process, so API
// keys never reach the page. Keys are encrypted with Electron's safeStorage
// (Windows data protection) and kept in userData, not in the library folder,
// which may be synced. Every call is metered: usage and an estimated cost are
// recorded per month, and calls stop once the monthly limit is reached.
//
// Anthropic (Claude) handles text and images. OpenAI handles text and images
// too, and is the only option for transcription: Claude's API has no audio
// input.
//
// Channels: x:ai:get, x:ai:setConfig, x:ai:setKey, x:ai:models, x:ai:run,
// x:ai:transcribe, x:ai:resetUsage.

const { app, ipcMain, safeStorage } = require('electron');
const path = require('path');
const fs = require('fs');
const fsp = fs.promises;

const PROVIDERS = ['anthropic', 'openai'];
const TASKS = ['format', 'points', 'todo', 'table', 'image'];
const FEATURES = ['format', 'todo', 'points', 'table', 'image', 'transcribe'];
const EFFORTS = { anthropic: ['low', 'medium', 'high', 'xhigh', 'max'], openai: ['minimal', 'low', 'medium', 'high'] };
const MAX_TEXT = 60000;
const MAX_IMAGE_B64 = 5 * 1024 * 1024;
const MAX_AUDIO = 25 * 1024 * 1024;
const KEEP_RECORDS = 300;

// Estimated prices in USD per 1M tokens (input, output). Users can override
// any of them in AI settings; models not listed have no estimate until they do.
const PRICES = {
  'claude-fable-5-2': [8, 40], 'claude-fable-5-1': [10, 50], 'claude-fable-5': [10, 50],
  'claude-mythos-5-2': [8, 40], 'claude-mythos-5-1': [10, 50],
  'claude-opus-5-5': [4, 20], 'claude-opus-5': [5, 25], 'claude-opus-4-8': [5, 25], 'claude-opus-4-7': [5, 25],
  'claude-opus-4-6': [5, 25], 'claude-opus-4-5': [5, 25],
  'claude-sonnet-5-5': [2, 10], 'claude-sonnet-5': [2, 10], 'claude-sonnet-4-6': [3, 15], 'claude-sonnet-4-5': [3, 15],
  'claude-haiku-5-5': [0.1, 0.5], 'claude-haiku-4-5': [1, 5],
  'gpt-5': [1.25, 10], 'gpt-5-mini': [0.25, 2], 'gpt-5-nano': [0.05, 0.4],
  'gpt-4.1': [2, 8], 'gpt-4.1-mini': [0.4, 1.6], 'gpt-4.1-nano': [0.1, 0.4],
  'gpt-4o': [2.5, 10], 'gpt-4o-mini': [0.15, 0.6], 'o3': [2, 8], 'o4-mini': [1.1, 4.4],
};
// Transcription, USD per minute of audio.
const PER_MINUTE = { 'whisper-1': 0.006, 'gpt-4o-transcribe': 0.006, 'gpt-4o-mini-transcribe': 0.003 };

const DEFAULTS = {
  provider: 'anthropic',
  model: { anthropic: 'claude-opus-5-5', openai: '' },
  effort: { anthropic: 'low', openai: 'low' },
  thinking: 'adaptive', // 'adaptive' | 'off' (Anthropic)
  features: Object.fromEntries(FEATURES.map((f) => [f, true])),
  limit: 5, // USD per calendar month
  transcribeModel: 'gpt-4o-mini-transcribe',
  prices: {}, // { modelId: [in, out] } overrides
};

// ---------- prompts ----------

const COMMON = 'You transform notes inside a note-taking app. Answer only with JSON that matches the schema. '
  + 'Keep the language of the note. Never invent facts, names, dates or numbers that are not in the note.';

const INLINE = 'In each block\'s html field, use only these tags for inline formatting: <b>, <i>, <code>, and <br> for '
  + 'a line break inside a block. Escape <, > and & that are part of the text. A block is a paragraph (p), '
  + 'a heading (h1, h2), one bullet (bullet) or a quote.';

const SYSTEM = {
  format: `${COMMON}\nReformat the note so it is clean and easy to read: fix spacing, capitalization, punctuation and `
    + 'obvious typos, and use headings, bullets and short paragraphs where they help. Keep the author\'s wording and every '
    + `piece of information; do not summarize or add commentary.\n${INLINE}`,
  points: `${COMMON}\nTurn the note into concise bullet points, one idea per bullet, keeping all the key information. `
    + `Start with one short h2 heading only when the note has an obvious topic. Every other block is a bullet.\n${INLINE}`,
  todo: `${COMMON}\nTurn the note into a to-do checklist: one actionable task per item, short, starting with a verb `
    + 'where natural. Mark an item done only if the note says it is done. title is a short name for the list, or an '
    + 'empty string when there is no clear one.',
  table: `${COMMON}\nTurn the note into a table. Choose sensible columns from the content and put their names in `
    + 'columns. rows holds the data rows only; each row has exactly one cell per column, in the same order. Keep cells '
    + 'short and use an empty string for a missing value.',
  image: `${COMMON}\nRead the image. If it contains text (a document, screenshot, slide, whiteboard or handwriting), `
    + 'transcribe that text faithfully and keep its structure with headings and bullets. Otherwise describe what the '
    + `image shows in two or three short sentences.\n${INLINE}`,
};

const BLOCKS = {
  type: 'object',
  properties: {
    blocks: {
      type: 'array',
      items: {
        type: 'object',
        properties: { style: { type: 'string', enum: ['p', 'h1', 'h2', 'bullet', 'quote'] }, html: { type: 'string' } },
        required: ['style', 'html'],
        additionalProperties: false,
      },
    },
  },
  required: ['blocks'],
  additionalProperties: false,
};
const SCHEMAS = {
  format: BLOCKS,
  points: BLOCKS,
  image: BLOCKS,
  todo: {
    type: 'object',
    properties: {
      title: { type: 'string' },
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: { text: { type: 'string' }, done: { type: 'boolean' } },
          required: ['text', 'done'],
          additionalProperties: false,
        },
      },
    },
    required: ['title', 'items'],
    additionalProperties: false,
  },
  table: {
    type: 'object',
    properties: {
      columns: { type: 'array', items: { type: 'string' } },
      rows: { type: 'array', items: { type: 'array', items: { type: 'string' } } },
    },
    required: ['columns', 'rows'],
    additionalProperties: false,
  },
};

// ---------- helpers ----------

class AiError extends Error {
  constructor(message, code = 'error') { super(message); this.code = code; }
}

const monthKey = (t = Date.now()) => new Date(t).toISOString().slice(0, 7);
const round6 = (v) => Math.round(v * 1e6) / 1e6;

function parseJson(text) {
  const s = String(text || '').trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const a = s.indexOf('{');
  const b = s.lastIndexOf('}');
  if (a >= 0 && b > a) { try { return JSON.parse(s.slice(a, b + 1)); } catch { /* fall through */ } }
  throw new AiError('The model did not return a usable answer. Try again.');
}

function cleanResult(task, data) {
  if (task === 'todo') {
    const items = (Array.isArray(data.items) ? data.items : [])
      .map((x) => ({ text: String(x && x.text || '').trim().slice(0, 2000), done: !!(x && x.done) }))
      .filter((x) => x.text).slice(0, 300);
    if (!items.length) throw new AiError('No tasks were found in this text.');
    return { title: String(data.title || '').trim().slice(0, 200), items };
  }
  if (task === 'table') {
    const columns = (Array.isArray(data.columns) ? data.columns : []).map((c) => String(c ?? '').slice(0, 200)).slice(0, 40);
    if (!columns.length) throw new AiError('No table could be made from this text.');
    const rows = (Array.isArray(data.rows) ? data.rows : []).slice(0, 500)
      .map((r) => columns.map((_, k) => String((Array.isArray(r) ? r[k] : '') ?? '').slice(0, 2000)));
    return { columns, rows };
  }
  const blocks = (Array.isArray(data.blocks) ? data.blocks : [])
    .map((b) => ({ style: ['p', 'h1', 'h2', 'bullet', 'quote'].includes(b && b.style) ? b.style : 'p', html: String(b && b.html || '').slice(0, 20000) }))
    .filter((b) => b.html.trim()).slice(0, 400);
  if (!blocks.length) throw new AiError('The model returned no text.');
  return { blocks };
}

// ---------- register ----------

exports.register = (ctx) => {
  const dir = path.join(app.getPath('userData'), 'ai');
  const CONFIG = path.join(dir, 'config.json');
  const KEYS = path.join(dir, 'keys.json');
  const USAGE = path.join(dir, 'usage.json');

  let config = null;
  let keys = null; // { provider: base64 encrypted }
  let usage = null; // { months: { 'YYYY-MM': agg }, total: agg, records: [] }
  const envKeys = {}; // development only, from .env
  const plain = new Map(); // provider -> decrypted key, kept in memory
  const modelCache = new Map(); // provider -> { at, list }

  async function ensure() {
    if (config) return;
    await fsp.mkdir(dir, { recursive: true });
    const c = (await ctx.readJson(CONFIG)) || {};
    config = {
      ...DEFAULTS, ...c,
      model: { ...DEFAULTS.model, ...(c.model || {}) },
      effort: { ...DEFAULTS.effort, ...(c.effort || {}) },
      features: { ...DEFAULTS.features, ...(c.features || {}) },
      prices: { ...(c.prices || {}) },
    };
    keys = (await ctx.readJson(KEYS)) || {};
    usage = (await ctx.readJson(USAGE)) || {};
    usage.months = usage.months || {};
    usage.total = usage.total || { cost: 0, calls: 0, in: 0, out: 0 };
    usage.records = Array.isArray(usage.records) ? usage.records : [];
    if (!app.isPackaged) loadDevEnv();
  }

  // Running from source: a .env file in the project can supply keys
  // (ANTHROPIC_API_KEY=..., OPENAI_API_KEY=..., or a bare key on a line).
  // The installed app never reads it.
  function loadDevEnv() {
    try {
      const raw = fs.readFileSync(path.join(ctx.paths.ROOT, '.env'), 'utf8');
      for (const line of raw.split(/\r?\n/)) {
        const m = line.trim().match(/^(?:(ANTHROPIC_API_KEY|OPENAI_API_KEY)\s*=\s*)?["']?([A-Za-z0-9_-]{20,})["']?$/);
        if (!m) continue;
        const key = m[2];
        const which = m[1] === 'ANTHROPIC_API_KEY' || (!m[1] && key.startsWith('sk-ant-')) ? 'anthropic'
          : m[1] === 'OPENAI_API_KEY' || (!m[1] && key.startsWith('sk-')) ? 'openai' : null;
        if (which && !envKeys[which]) envKeys[which] = key;
      }
    } catch { /* no .env */ }
  }

  const saveConfig = () => ctx.writeAtomic(CONFIG, JSON.stringify(config, null, 2));
  const saveKeys = () => ctx.writeAtomic(KEYS, JSON.stringify(keys));
  const saveUsage = () => ctx.writeAtomic(USAGE, JSON.stringify(usage));

  async function getKey(provider) {
    if (keys[provider]) {
      if (plain.has(provider)) return plain.get(provider);
      try {
        const { result, shouldReEncrypt } = await safeStorage.decryptStringAsync(Buffer.from(keys[provider], 'base64'));
        plain.set(provider, result);
        if (shouldReEncrypt) {
          keys[provider] = (await safeStorage.encryptStringAsync(result)).toString('base64');
          saveKeys().catch(() => {});
        }
        return result;
      } catch { return null; }
    }
    return envKeys[provider] || null;
  }

  async function keyInfo(provider) {
    const k = await getKey(provider);
    if (!k) return { set: false };
    return { set: true, source: keys[provider] ? 'saved' : 'env', hint: `…${k.slice(-4)}` };
  }

  function price(model) {
    const o = config.prices[model];
    if (Array.isArray(o) && o.length === 2 && o.every((v) => Number.isFinite(v) && v >= 0)) return { in: o[0], out: o[1], custom: true };
    let p = PRICES[model];
    if (!p) {
      // Dated snapshots (claude-haiku-4-5-20251001, gpt-4o-2024-08-06) use their family's price.
      const base = Object.keys(PRICES).filter((k) => model.startsWith(`${k}-`)).sort((a, b) => b.length - a.length)[0];
      p = base ? PRICES[base] : null;
    }
    return p ? { in: p[0], out: p[1], custom: false } : null;
  }

  function summary() {
    const m = usage.months[monthKey()] || { cost: 0, calls: 0, in: 0, out: 0, byTask: {} };
    return {
      month: monthKey(), limit: config.limit,
      cost: round6(m.cost), calls: m.calls, in: m.in, out: m.out, byTask: m.byTask || {},
      total: { ...usage.total, cost: round6(usage.total.cost) },
      recent: usage.records.slice(-8).reverse(),
    };
  }

  function checkLimit() {
    const m = usage.months[monthKey()];
    const spent = m ? m.cost : 0;
    if (!(config.limit > 0) || spent >= config.limit) {
      throw new AiError(`This month's AI limit ($${Number(config.limit).toFixed(2)}) has been reached. Raise it in AI settings to keep going.`, 'limit');
    }
  }

  function record(r) {
    const k = monthKey();
    const m = usage.months[k] || (usage.months[k] = { cost: 0, calls: 0, in: 0, out: 0, byTask: {} });
    const t = m.byTask[r.task] || (m.byTask[r.task] = { calls: 0, cost: 0 });
    for (const agg of [m, usage.total]) { agg.cost += r.cost || 0; agg.calls += 1; agg.in += r.in || 0; agg.out += r.out || 0; }
    t.calls += 1;
    t.cost = round6(t.cost + (r.cost || 0));
    usage.records.push({ t: Date.now(), ...r, cost: round6(r.cost || 0) });
    if (usage.records.length > KEEP_RECORDS) usage.records.splice(0, usage.records.length - KEEP_RECORDS);
    saveUsage().catch((err) => console.error('ai usage save', err));
    ctx.send('x:ai:usage', summary());
  }

  // ---------- Anthropic ----------

  let SDK = null;
  function anthropicClient(key) {
    if (!SDK) SDK = require('@anthropic-ai/sdk');
    const Anthropic = SDK.default || SDK;
    return new Anthropic({ apiKey: key, timeout: 120000, maxRetries: 2 });
  }

  // Models that always think (thinking can't be turned off), and the one that
  // turns it off with "between_tools" instead of "disabled".
  const ALWAYS_THINKS = /^claude-(opus-5-5|fable-|mythos-)/;
  const BETWEEN_TOOLS = /^claude-sonnet-5-5/;
  const OFF_ONLY_UP_TO_HIGH = /^claude-(opus-5$|opus-5-|haiku-5-5|sonnet-5-5)/;
  const FALLBACKS = /^claude-(fable-5-[12]|opus-5-5|opus-5$|sonnet-5-5)/;

  async function anthropicModels(key) {
    const client = anthropicClient(key);
    const list = [];
    for await (const m of client.models.list({ limit: 100 })) {
      const c = m.capabilities || {};
      const t = (c.thinking && c.thinking.types) || {};
      const e = c.effort || {};
      list.push({
        id: m.id,
        name: m.display_name || m.id,
        effort: EFFORTS.anthropic.filter((k) => e[k] && e[k].supported),
        adaptive: !!(t.adaptive && t.adaptive.supported),
        budget: !!(t.enabled && t.enabled.supported) && !(t.adaptive && t.adaptive.supported),
        thinkingLocked: ALWAYS_THINKS.test(m.id),
        image: c.image_input ? !!c.image_input.supported : true,
        price: price(m.id),
      });
    }
    return list;
  }

  function thinkingParam(model, info, mode, effort) {
    const strong = effort === 'xhigh' || effort === 'max';
    if (mode === 'off') {
      if (ALWAYS_THINKS.test(model)) return undefined; // always on; effort controls depth
      if (BETWEEN_TOOLS.test(model)) return strong ? undefined : { type: 'between_tools' };
      if (OFF_ONLY_UP_TO_HIGH.test(model)) return strong ? undefined : { type: 'disabled' };
      if (info && info.budget) return undefined; // older models: no thinking unless asked for
      return { type: 'disabled' };
    }
    if (info && info.budget) return { type: 'enabled', budget_tokens: 4000 };
    return { type: 'adaptive' };
  }

  async function runAnthropic(key, task, text, image) {
    const model = config.model.anthropic || DEFAULTS.model.anthropic;
    const info = (modelCache.get('anthropic')?.list || []).find((m) => m.id === model);
    const want = config.effort.anthropic;
    let effort = null;
    if (want && want !== 'default') {
      const ok = info ? info.effort : EFFORTS.anthropic;
      if (ok.includes(want)) effort = want;
      else effort = [...ok].reverse().find((k) => EFFORTS.anthropic.indexOf(k) < EFFORTS.anthropic.indexOf(want)) || null;
    }
    const content = [];
    if (image) content.push({ type: 'image', source: { type: 'base64', media_type: image.mediaType, data: image.data } });
    content.push({ type: 'text', text: text || 'Read this image.' });

    const params = {
      model,
      max_tokens: 16000,
      system: SYSTEM[task],
      messages: [{ role: 'user', content }],
      output_config: { format: { type: 'json_schema', schema: SCHEMAS[task] } },
    };
    if (effort) params.output_config.effort = effort;
    const thinking = thinkingParam(model, info, config.thinking, effort);
    if (thinking) params.thinking = thinking;
    if (FALLBACKS.test(model)) { params.betas = ['server-side-fallback-2026-07-01']; params.fallbacks = 'default'; }

    const client = anthropicClient(key);
    const Anthropic = SDK.default || SDK;
    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = params.betas ? await client.beta.messages.create(params) : await client.messages.create(params);
        break;
      } catch (err) {
        // Step back from optional settings a model rejects, one at a time.
        const msg = String(err && err.message || '');
        if (err instanceof Anthropic.BadRequestError && attempt < 4) {
          if (params.fallbacks && /fallback/i.test(msg)) { delete params.fallbacks; delete params.betas; continue; }
          if (params.thinking && /thinking/i.test(msg)) { delete params.thinking; continue; }
          if (params.output_config.effort && /effort/i.test(msg)) { delete params.output_config.effort; continue; }
          if (params.output_config.format && /format|schema|structured/i.test(msg)) {
            delete params.output_config.format;
            params.system += `\nReturn only a JSON object (no code fences) matching this JSON schema: ${JSON.stringify(SCHEMAS[task])}`;
            continue;
          }
        }
        throw anthropicError(err, Anthropic);
      }
    }

    const u = res.usage || {};
    const served = res.model || model;
    const p = price(served);
    const inTok = (u.input_tokens || 0) + (u.cache_creation_input_tokens || 0) + (u.cache_read_input_tokens || 0);
    const cost = p ? ((u.input_tokens || 0) * p.in + (u.cache_creation_input_tokens || 0) * p.in * 1.25
      + (u.cache_read_input_tokens || 0) * p.in * 0.1 + (u.output_tokens || 0) * p.out) / 1e6 : 0;
    record({ provider: 'anthropic', model: served, task, in: inTok, out: u.output_tokens || 0, cost, priced: !!p });

    if (res.stop_reason === 'refusal') throw new AiError('The model declined this request.');
    if (res.stop_reason === 'max_tokens') throw new AiError('The answer was too long. Try a shorter selection.');
    const textBlock = (res.content || []).filter((b) => b.type === 'text').map((b) => b.text).join('');
    return parseJson(textBlock);
  }

  function anthropicError(err, Anthropic) {
    if (err instanceof Anthropic.AuthenticationError) return new AiError('Anthropic rejected the API key. Check it in AI settings.', 'auth');
    if (err instanceof Anthropic.PermissionDeniedError) return new AiError('This API key can\'t use that model.', 'auth');
    if (err instanceof Anthropic.NotFoundError) return new AiError('That model isn\'t available. Pick another in AI settings.');
    if (err instanceof Anthropic.RateLimitError) return new AiError('Anthropic is rate limiting requests. Try again in a minute.');
    if (err instanceof Anthropic.APIConnectionError) return new AiError('Can\'t reach Anthropic. Check your connection.');
    if (err instanceof Anthropic.APIError) {
      const msg = (err.error && err.error.error && err.error.error.message) || err.message;
      return new AiError(`Anthropic: ${String(msg).slice(0, 300)}`);
    }
    return err instanceof AiError ? err : new AiError(String(err && err.message || err));
  }

  // ---------- OpenAI ----------

  const REASONING = /^(o\d|gpt-5)/;

  async function openai(key, pathName, init = {}) {
    let res;
    try {
      res = await fetch(`https://api.openai.com/v1/${pathName}`, {
        ...init,
        headers: { Authorization: `Bearer ${key}`, ...(init.headers || {}) },
        signal: AbortSignal.timeout(180000),
      });
    } catch {
      throw new AiError('Can\'t reach OpenAI. Check your connection.');
    }
    const body = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = (body.error && body.error.message) || `HTTP ${res.status}`;
      if (res.status === 401) throw new AiError('OpenAI rejected the API key. Check it in AI settings.', 'auth');
      if (res.status === 429) throw new AiError(`OpenAI: ${String(msg).slice(0, 300)}`);
      const e = new AiError(`OpenAI: ${String(msg).slice(0, 300)}`);
      e.status = res.status;
      e.raw = msg;
      throw e;
    }
    return body;
  }

  async function openaiModels(key) {
    const body = await openai(key, 'models');
    const ids = (body.data || []).map((m) => m.id);
    const chat = ids.filter((id) => /^(gpt-|o\d|chatgpt-)/.test(id)
      && !/(audio|realtime|tts|transcribe|image|search|embedding|instruct|moderation|codex|computer|deep-research|-preview)/.test(id))
      .sort();
    const list = chat.map((id) => ({
      id, name: id,
      effort: REASONING.test(id) ? EFFORTS.openai : [],
      adaptive: false, budget: false, thinkingLocked: false,
      image: /^(gpt-4o|gpt-4\.1|gpt-5|o3|o4|chatgpt-4o)/.test(id),
      price: price(id),
    }));
    const transcribe = ids.filter((id) => /transcribe|whisper/.test(id) && !/diarize/.test(id)).sort();
    return { list, transcribe };
  }

  async function runOpenAI(key, task, text, image) {
    let model = config.model.openai;
    if (!model) throw new AiError('Choose an OpenAI model in AI settings.', 'setup');
    const content = [{ type: 'text', text: text || 'Read this image.' }];
    if (image) content.push({ type: 'image_url', image_url: { url: `data:${image.mediaType};base64,${image.data}` } });
    const body = {
      model,
      messages: [{ role: 'system', content: SYSTEM[task] }, { role: 'user', content }],
      response_format: { type: 'json_schema', json_schema: { name: task, strict: true, schema: SCHEMAS[task] } },
      max_completion_tokens: 16000,
    };
    const eff = config.effort.openai;
    if (REASONING.test(model) && eff && eff !== 'default') body.reasoning_effort = eff;

    let res;
    for (let attempt = 0; ; attempt++) {
      try {
        res = await openai(key, 'chat/completions', {
          method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
        });
        break;
      } catch (err) {
        const msg = String(err.raw || '');
        if (err.status === 400 && attempt < 3) {
          if (body.reasoning_effort && /reasoning/i.test(msg)) { delete body.reasoning_effort; continue; }
          if (body.response_format && /response_format|json_schema/i.test(msg)) {
            body.response_format = { type: 'json_object' };
            body.messages[0].content += `\nReturn only a JSON object matching this JSON schema: ${JSON.stringify(SCHEMAS[task])}`;
            continue;
          }
        }
        throw err;
      }
    }
    model = res.model || model;
    const u = res.usage || {};
    const p = price(model) || price(config.model.openai);
    const cost = p ? ((u.prompt_tokens || 0) * p.in + (u.completion_tokens || 0) * p.out) / 1e6 : 0;
    record({ provider: 'openai', model, task, in: u.prompt_tokens || 0, out: u.completion_tokens || 0, cost, priced: !!p });
    const choice = (res.choices || [])[0] || {};
    if (choice.message && choice.message.refusal) throw new AiError('The model declined this request.');
    if (choice.finish_reason === 'length') throw new AiError('The answer was too long. Try a shorter selection.');
    return parseJson(choice.message && choice.message.content);
  }

  // ---------- IPC ----------

  const guard = (fn) => async (...args) => {
    try {
      await ensure();
      return { ok: true, ...(await fn(...args)) };
    } catch (err) {
      if (!(err instanceof AiError)) console.error('ai', err);
      return { ok: false, error: String(err && err.message || err), code: err && err.code || 'error' };
    }
  };

  async function state() {
    return {
      config,
      keys: Object.fromEntries(await Promise.all(PROVIDERS.map(async (p) => [p, await keyInfo(p)]))),
      usage: summary(),
      encryption: await safeStorage.isAsyncEncryptionAvailable(),
      perMinute: PER_MINUTE,
      dev: !app.isPackaged,
    };
  }

  ipcMain.handle('x:ai:get', guard(async () => state()));

  ipcMain.handle('x:ai:setConfig', guard(async (_e, patch) => {
    if (!patch || typeof patch !== 'object') throw new AiError('Bad settings.');
    if (PROVIDERS.includes(patch.provider)) config.provider = patch.provider;
    for (const p of PROVIDERS) {
      if (patch.model && typeof patch.model[p] === 'string' && patch.model[p].length < 120) config.model[p] = patch.model[p];
      if (patch.effort && (patch.effort[p] === 'default' || EFFORTS[p].includes(patch.effort[p]))) config.effort[p] = patch.effort[p];
    }
    if (patch.thinking === 'adaptive' || patch.thinking === 'off') config.thinking = patch.thinking;
    if (patch.features && typeof patch.features === 'object') {
      for (const f of FEATURES) if (typeof patch.features[f] === 'boolean') config.features[f] = patch.features[f];
    }
    if (patch.limit !== undefined) {
      const v = Number(patch.limit);
      if (!Number.isFinite(v) || v < 0 || v > 100000) throw new AiError('The limit must be a number of dollars.');
      config.limit = Math.round(v * 100) / 100;
    }
    if (typeof patch.transcribeModel === 'string' && patch.transcribeModel.length < 80) config.transcribeModel = patch.transcribeModel;
    if (patch.price && typeof patch.price.model === 'string') {
      const { model, value } = patch.price;
      if (value === null) delete config.prices[model];
      else if (Array.isArray(value) && value.length === 2 && value.every((v) => Number.isFinite(v) && v >= 0 && v < 10000)) config.prices[model] = value;
      for (const c of modelCache.values()) for (const m of c.list) if (m.id === model) m.price = price(model);
    }
    await saveConfig();
    return state();
  }));

  ipcMain.handle('x:ai:setKey', guard(async (_e, provider, key) => {
    if (!PROVIDERS.includes(provider)) throw new AiError('Unknown provider.');
    if (key === null) {
      delete keys[provider];
      plain.delete(provider);
      await saveKeys();
      modelCache.delete(provider);
      return state();
    }
    key = String(key || '').trim();
    if (!/^[\w-]{20,300}$/.test(key)) throw new AiError('That doesn\'t look like an API key.');
    if (!(await safeStorage.isAsyncEncryptionAvailable())) throw new AiError('This PC can\'t encrypt the key, so it wasn\'t saved.');
    // Check the key by listing models before saving it.
    const listed = provider === 'anthropic' ? { list: await anthropicModels(key).catch((err) => { throw anthropicError(err, (SDK.default || SDK)); }) } : await openaiModels(key);
    keys[provider] = (await safeStorage.encryptStringAsync(key)).toString('base64');
    plain.set(provider, key);
    await saveKeys();
    modelCache.set(provider, { at: Date.now(), ...listed });
    return state();
  }));

  ipcMain.handle('x:ai:models', guard(async (_e, provider, refresh) => {
    if (!PROVIDERS.includes(provider)) throw new AiError('Unknown provider.');
    const key = await getKey(provider);
    if (!key) return { list: [], transcribe: [] };
    const c = modelCache.get(provider);
    if (c && !refresh && Date.now() - c.at < 30 * 60 * 1000) return { list: c.list, transcribe: c.transcribe || [] };
    const listed = provider === 'anthropic'
      ? { list: await anthropicModels(key).catch((err) => { throw anthropicError(err, (SDK.default || SDK)); }) }
      : await openaiModels(key);
    modelCache.set(provider, { at: Date.now(), ...listed });
    return { list: listed.list, transcribe: listed.transcribe || [] };
  }));

  ipcMain.handle('x:ai:run', guard(async (_e, req) => {
    const task = req && req.task;
    if (!TASKS.includes(task)) throw new AiError('Unknown action.');
    const feature = task === 'image' ? 'image' : task;
    if (!config.features[feature]) throw new AiError('This action is turned off in AI settings.', 'setup');
    const text = String(req.text || '').slice(0, MAX_TEXT + 1);
    if (text.length > MAX_TEXT) throw new AiError('That is too much text for one request. Select less.');
    let image = null;
    if (task === 'image') {
      const im = req.image || {};
      if (!/^image\/(jpeg|png|webp|gif)$/.test(im.mediaType) || typeof im.data !== 'string' || !im.data) throw new AiError('Can\'t read this image.');
      if (im.data.length > MAX_IMAGE_B64) throw new AiError('This image is too large.');
      image = { mediaType: im.mediaType, data: im.data };
    } else if (!text.trim()) {
      throw new AiError('There is no text to work with.');
    }
    const provider = config.provider;
    const key = await getKey(provider);
    if (!key) throw new AiError(`Add your ${provider === 'anthropic' ? 'Anthropic' : 'OpenAI'} API key in AI settings first.`, 'setup');
    checkLimit();
    if (provider === 'anthropic' && !modelCache.get('anthropic')) {
      try { modelCache.set('anthropic', { at: Date.now(), list: await anthropicModels(key) }); } catch { /* capabilities are optional */ }
    }
    const data = provider === 'anthropic' ? await runAnthropic(key, task, text, image) : await runOpenAI(key, task, text, image);
    return { result: cleanResult(task, data) };
  }));

  ipcMain.handle('x:ai:transcribe', guard(async (_e, req) => {
    if (!config.features.transcribe) throw new AiError('Transcription is turned off in AI settings.', 'setup');
    const key = await getKey('openai');
    if (!key) throw new AiError('Transcription uses OpenAI. Add an OpenAI API key in AI settings.', 'setup');
    checkLimit();
    const name = path.basename(String(req && req.file || ''));
    const file = path.join(ctx.paths.MEDIA, name);
    if (!name || !ctx.isInside(ctx.paths.MEDIA, file)) throw new AiError('Can\'t find this recording.');
    const stat = await fsp.stat(file).catch(() => null);
    if (!stat) throw new AiError('Can\'t find this recording.');
    if (stat.size > MAX_AUDIO) throw new AiError('This recording is over 25 MB, too long to transcribe in one go.');
    const ext = path.extname(name).slice(1).toLowerCase();
    const mime = { webm: 'audio/webm', ogg: 'audio/ogg', mp3: 'audio/mpeg', m4a: 'audio/mp4', mp4: 'audio/mp4', wav: 'audio/wav', mpeg: 'audio/mpeg', mpga: 'audio/mpeg', flac: 'audio/flac' }[ext];
    if (!mime) throw new AiError('This audio format can\'t be transcribed.');
    const form = new FormData();
    form.append('file', new Blob([await fsp.readFile(file)], { type: mime }), name);
    const model = config.transcribeModel || DEFAULTS.transcribeModel;
    form.append('model', model);
    form.append('response_format', 'json');
    const body = await openai(key, 'audio/transcriptions', { method: 'POST', body: form });
    const minutes = Math.max(0, Number(req.duration) || 0) / 60;
    const rate = PER_MINUTE[model] ?? PER_MINUTE['gpt-4o-transcribe'];
    const u = body.usage || {};
    record({ provider: 'openai', model, task: 'transcribe', in: u.input_tokens || 0, out: u.output_tokens || 0, cost: minutes * rate, priced: true, seconds: Math.round(minutes * 60) });
    const text = String(body.text || '').trim();
    if (!text) throw new AiError('No speech was found in this recording.');
    return { text: text.slice(0, 200000) };
  }));

  ipcMain.handle('x:ai:resetUsage', guard(async () => {
    delete usage.months[monthKey()];
    usage.records = usage.records.filter((r) => monthKey(r.t) !== monthKey());
    await saveUsage();
    return state();
  }));
};
