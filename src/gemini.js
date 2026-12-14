import { SIZES, TYPES, CHALLENGE_RATINGS, MONSTER_FIELDS } from './models/index.js';

const MODEL = process.env.GEMINI_MODEL || 'gemini-3.6-flash';
// Gemini 3.x uses thinkingLevel (not thinkingBudget). "low" keeps replies fast enough for
// Netlify's 10 s function limit. Set GEMINI_THINKING_LEVEL=off to send no thinking config.
const THINKING_LEVEL = process.env.GEMINI_THINKING_LEVEL ?? 'low';
const ENDPOINT = (model) => `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`;

const abilityProp = { type: 'INTEGER', description: 'Ability score, 1-30' };

const responseSchema = {
  type: 'OBJECT',
  properties: {
    Name: { type: 'STRING' },
    Size: { type: 'STRING', enum: SIZES },
    Type: { type: 'STRING', enum: TYPES },
    Alignment: { type: 'STRING', description: 'e.g. "Chaotic Evil", "Unaligned"' },
    STR: abilityProp, DEX: abilityProp, CON: abilityProp, INT: abilityProp, WIS: abilityProp, CHA: abilityProp,
    Health_Points: { type: 'INTEGER' },
    Armor_Class: { type: 'INTEGER' },
    Speed: { type: 'INTEGER', description: 'Walking speed in feet' },
    Saving_Throws: { type: 'INTEGER', description: 'Single typical saving throw bonus, -5 to 20' },
    Challenge_Rating: { type: 'NUMBER', description: 'One of 0, 0.125, 0.25, 0.5, or a whole number 1-30' },
    Abilities_Innate: { type: 'STRING', description: 'Traits, special abilities and innate effects as plain text' },
    Languages: { type: 'STRING' },
    Senses: { type: 'STRING' },
    Actions: { type: 'ARRAY', items: { type: 'STRING' }, description: 'One action per item, with attack bonus, reach and damage' },
    Description: { type: 'STRING', description: 'Short lore blurb, 2-4 sentences' },
  },
  required: MONSTER_FIELDS.filter((f) => f !== 'Speed'),
};

/** Keep only well-formed values; anything else is dropped so the form can handle it. */
function sanitize(raw) {
  const out = {};
  const str = (k, max) => { if (typeof raw[k] === 'string' && raw[k].trim()) out[k] = raw[k].trim().slice(0, max); };
  const int = (k, min, max) => {
    const n = Math.round(Number(raw[k]));
    if (Number.isFinite(n)) out[k] = Math.min(max, Math.max(min, n));
  };

  str('Name', 80); str('Alignment', 40);
  str('Abilities_Innate', 4000); str('Languages', 500); str('Senses', 500); str('Description', 4000);
  if (SIZES.includes(raw.Size)) out.Size = raw.Size;
  if (TYPES.includes(raw.Type)) out.Type = raw.Type;
  for (const k of ['STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA']) int(k, 1, 30);
  int('Health_Points', 1, 9999); int('Armor_Class', 1, 30); int('Speed', 0, 999); int('Saving_Throws', -5, 20);
  const cr = Number(raw.Challenge_Rating);
  if (CHALLENGE_RATINGS.includes(cr)) out.Challenge_Rating = cr;
  if (Array.isArray(raw.Actions)) {
    out.Actions = raw.Actions.filter((a) => typeof a === 'string' && a.trim()).slice(0, 20).map((a) => a.trim().slice(0, 1000));
  }
  return out;
}

export async function generateMonster({ prompt, partial }) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    const err = new Error('GEMINI_API_KEY is not configured on the server.');
    err.status = 503;
    throw err;
  }

  const known = Object.keys(partial).length ? JSON.stringify(partial, null, 2) : 'None';
  const instruction = [
    'You are a Dungeons & Dragons 5th edition monster designer.',
    'Design one balanced monster and return it as JSON that matches the schema.',
    'Stats, hit points, armor class and challenge rating must be consistent with each other and with official D&D 5e guidelines.',
    'Fields the user already filled in are fixed: repeat them unchanged and design everything else around them.',
    `User prompt: ${prompt || '(none, base the monster on the fixed fields)'}`,
    `Fixed fields:\n${known}`,
  ].join('\n\n');

  const body = {
    contents: [{ role: 'user', parts: [{ text: instruction }] }],
    generationConfig: {
      responseMimeType: 'application/json',
      responseSchema,
      // Gemini 3 is tuned for its default temperature (1.0), so none is set here.
      ...(THINKING_LEVEL && THINKING_LEVEL !== 'off' ? { thinkingConfig: { thinkingLevel: THINKING_LEVEL } } : {}),
    },
  };

  // Netlify's default function timeout is 10 s; fail a little earlier with a clear message.
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 9000);

  let res;
  try {
    res = await fetch(ENDPOINT(MODEL), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': apiKey },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
  } catch (e) {
    const err = new Error(e.name === 'AbortError' ? 'Gemini took too long to respond. Try again.' : 'Could not reach Gemini.');
    err.status = 504;
    throw err;
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok) {
    console.error('Gemini error', res.status, await res.text().catch(() => ''));
    const messages = {
      402: 'Gemini says this key\'s project is billed (prepay credits depleted). Use a key from a project with no billing account linked.',
      403: 'Gemini rejected the API key. Check GEMINI_API_KEY and that the model is available to it.',
      404: 'Gemini model not found. Check GEMINI_MODEL.',
      429: 'Gemini rate limit reached. Try again shortly.',
    };
    const err = new Error(messages[res.status] ?? 'Gemini request failed.');
    err.status = 502;
    throw err;
  }

  const data = await res.json();
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text ?? '').join('') ?? '';
  try {
    return sanitize(JSON.parse(text));
  } catch {
    const err = new Error('Gemini returned an unreadable response. Try again.');
    err.status = 502;
    throw err;
  }
}
