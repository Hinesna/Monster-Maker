import { Router } from 'express';
import mongoose from 'mongoose';
import {
  monsterModel, encounterModel, MONSTER_FIELDS, USERNAME_PATTERN, TYPES, SIZES,
} from '../models/index.js';
import { generateMonster } from '../gemini.js';

const router = Router();

/* ------------------------------ helpers ------------------------------ */

const httpError = (status, message, fields) => Object.assign(new Error(message), { status, fields });
const asString = (v) => (typeof v === 'string' ? v : '');

function authorOf(req) {
  const author = asString(req.query.author ?? req.body?.author).trim();
  if (!USERNAME_PATTERN.test(author)) {
    throw httpError(400, 'A valid display name is required (2-24 letters, numbers, - or _).');
  }
  return author;
}

const escapeRegex = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function pickMonster(body = {}) {
  const out = {};
  for (const key of MONSTER_FIELDS) {
    if (body[key] === undefined) continue;
    out[key] = key === 'Actions' && typeof body[key] === 'string'
      ? body[key].split('\n').map((s) => s.trim()).filter(Boolean)
      : body[key];
  }
  return out;
}

/** Rebuild every encounter of a user from their current monsters (after a monster edit/delete). */
async function syncEncounters(author) {
  const Monster = monsterModel(author);
  const Encounter = encounterModel(author);
  const monsters = new Map((await Monster.find().lean()).map((m) => [m.uid, m]));

  for (const enc of await Encounter.find()) {
    const next = enc.Monsters
      .filter((e) => monsters.has(e.Monster_uid))
      .map((e) => {
        const m = monsters.get(e.Monster_uid);
        return { Monster_uid: m.uid, Name: m.Name, Type: m.Type, Challenge_Rating: m.Challenge_Rating, Count: e.Count };
      });
    if (next.length === 0) { await enc.deleteOne(); continue; }
    enc.Monsters = next;
    enc.Challenge_Rating_Total = next.reduce((sum, e) => sum + e.Challenge_Rating * e.Count, 0);
    await enc.save();
  }
}

async function buildEncounterFields(author, body) {
  const wanted = new Map();
  for (const item of Array.isArray(body.Monsters) ? body.Monsters : []) {
    const uid = asString(item?.Monster_uid);
    const count = Number(item?.Count);
    if (!uid || !Number.isInteger(count) || count < 1) continue;
    wanted.set(uid, Math.min(99, (wanted.get(uid) ?? 0) + count));
  }

  const found = await monsterModel(author).find({ uid: { $in: [...wanted.keys()] } }).lean();
  if (found.length !== wanted.size) {
    throw httpError(400, 'One or more monsters no longer exist.', { Monsters: 'One or more monsters no longer exist.' });
  }

  const Monsters = found.map((m) => ({
    Monster_uid: m.uid, Name: m.Name, Type: m.Type, Challenge_Rating: m.Challenge_Rating, Count: wanted.get(m.uid),
  }));
  return {
    Encounter_Name: body.Encounter_Name,
    Monsters,
    Challenge_Rating_Total: Monsters.reduce((sum, m) => sum + m.Challenge_Rating * m.Count, 0),
  };
}

/* ------------------------------- GET -------------------------------- */

router.get('/monsters', async (req, res) => {
  const author = authorOf(req);
  const filter = {};

  const q = asString(req.query.q).trim().slice(0, 80);
  if (q) filter.Name = { $regex: escapeRegex(q), $options: 'i' };
  if (TYPES.includes(req.query.type)) filter.Type = req.query.type;
  if (SIZES.includes(req.query.size)) filter.Size = req.query.size;

  const min = asString(req.query.minCr) === '' ? NaN : Number(req.query.minCr);
  const max = asString(req.query.maxCr) === '' ? NaN : Number(req.query.maxCr);
  if (Number.isFinite(min) || Number.isFinite(max)) {
    filter.Challenge_Rating = {};
    if (Number.isFinite(min)) filter.Challenge_Rating.$gte = min;
    if (Number.isFinite(max)) filter.Challenge_Rating.$lte = max;
  }

  const sorts = {
    newest: { createdAt: -1 },
    oldest: { createdAt: 1 },
    name: { Name: 1 },
    'cr-asc': { Challenge_Rating: 1, Name: 1 },
    'cr-desc': { Challenge_Rating: -1, Name: 1 },
  };
  const sort = sorts[req.query.sort] ?? sorts.newest;

  // Sent to the browser exactly as MongoDB returned it.
  res.json(await monsterModel(author).find(filter).sort(sort).lean());
});

router.get('/encounters', async (req, res) => {
  const author = authorOf(req);
  const filter = {};
  const q = asString(req.query.q).trim().slice(0, 80);
  if (q) filter.Encounter_Name = { $regex: escapeRegex(q), $options: 'i' };

  const sorts = {
    newest: { createdAt: -1 },
    name: { Encounter_Name: 1 },
    'cr-asc': { Challenge_Rating_Total: 1 },
    'cr-desc': { Challenge_Rating_Total: -1 },
  };
  res.json(await encounterModel(author).find(filter).sort(sorts[req.query.sort] ?? sorts.newest).lean());
});

/* ------------------------------- POST ------------------------------- */

router.post('/monsters', async (req, res) => {
  const author = authorOf(req);
  const doc = await monsterModel(author).create({ ...pickMonster(req.body), Author: author });
  res.status(201).json(doc.toJSON());
});

router.post('/monsters/update', async (req, res) => {
  const author = authorOf(req);
  const doc = await monsterModel(author).findOne({ uid: asString(req.body.uid) });
  if (!doc) throw httpError(404, 'Monster not found.');
  doc.set(pickMonster(req.body));
  await doc.save();
  await syncEncounters(author);
  res.json(doc.toJSON());
});

router.post('/monsters/delete', async (req, res) => {
  const author = authorOf(req);
  const result = await monsterModel(author).deleteOne({ uid: asString(req.body.uid) });
  if (result.deletedCount === 0) throw httpError(404, 'Monster not found.');
  await syncEncounters(author);
  res.json({ deleted: true });
});

router.post('/encounters', async (req, res) => {
  const author = authorOf(req);
  const fields = await buildEncounterFields(author, req.body);
  const doc = await encounterModel(author).create({ ...fields, Author: author });
  res.status(201).json(doc.toJSON());
});

router.post('/encounters/update', async (req, res) => {
  const author = authorOf(req);
  const doc = await encounterModel(author).findOne({ uid: asString(req.body.uid) });
  if (!doc) throw httpError(404, 'Encounter not found.');
  doc.set(await buildEncounterFields(author, req.body));
  await doc.save();
  res.json(doc.toJSON());
});

router.post('/encounters/delete', async (req, res) => {
  const author = authorOf(req);
  const result = await encounterModel(author).deleteOne({ uid: asString(req.body.uid) });
  if (result.deletedCount === 0) throw httpError(404, 'Encounter not found.');
  res.json({ deleted: true });
});

router.post('/generate', async (req, res) => {
  authorOf(req);
  const prompt = asString(req.body.prompt).trim().slice(0, 1000);
  const partial = pickMonster(req.body.partial);
  for (const [k, v] of Object.entries(partial)) {
    if (v === '' || v === null || (Array.isArray(v) && v.length === 0)) delete partial[k];
  }
  if (!prompt && Object.keys(partial).length === 0) {
    throw httpError(400, 'Enter a prompt or fill in at least one field first.', { Prompt: 'Describe the monster you want, or fill in a field.' });
  }
  res.json(await generateMonster({ prompt, partial }));
});

/* ------------------------- error handling -------------------------- */

router.use((req, res) => res.status(404).json({ error: 'Not found.' }));

// eslint-disable-next-line no-unused-vars
router.use((err, req, res, next) => {
  if (err instanceof mongoose.Error.ValidationError) {
    const fields = Object.fromEntries(Object.entries(err.errors).map(([path, e]) => [path.split('.')[0], e.message]));
    return res.status(400).json({ error: 'Please fix the highlighted fields.', fields });
  }
  if (err instanceof mongoose.Error.CastError) {
    return res.status(400).json({ error: `Invalid value for ${err.path}.`, fields: { [err.path]: `Invalid value for ${err.path}.` } });
  }
  if (err.status) return res.status(err.status).json({ error: err.message, fields: err.fields });
  console.error(err);
  res.status(500).json({ error: 'Something went wrong on the server.' });
});

export default router;
