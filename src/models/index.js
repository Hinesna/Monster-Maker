import mongoose from 'mongoose';
import { randomUUID } from 'node:crypto';

export const SIZES = ['Tiny', 'Small', 'Medium', 'Large', 'Huge', 'Gargantuan'];

export const TYPES = [
  'Aberration', 'Beast', 'Celestial', 'Construct', 'Dragon', 'Elemental', 'Fey',
  'Fiend', 'Giant', 'Humanoid', 'Monstrosity', 'Ooze', 'Plant', 'Undead',
];

export const CHALLENGE_RATINGS = [
  0, 0.125, 0.25, 0.5,
  ...Array.from({ length: 30 }, (_, i) => i + 1),
];

export const USERNAME_PATTERN = /^[A-Za-z0-9_-]{2,24}$/;

const isInt = { validator: Number.isInteger, message: '{PATH} must be a whole number.' };

const abilityScore = (label) => ({
  type: Number,
  required: [true, `${label} is required.`],
  min: [1, `${label} must be at least 1.`],
  max: [30, `${label} cannot be higher than 30.`],
  validate: isInt,
});

/* ----------------------------- Monster ----------------------------- */

const monsterSchema = new mongoose.Schema(
  {
    uid: { type: String, default: () => randomUUID(), unique: true, index: true },
    Author: { type: String, required: [true, 'Author is required.'], match: USERNAME_PATTERN },

    Name: { type: String, required: [true, 'Name is required.'], trim: true, maxlength: [80, 'Name is too long (80 max).'] },
    Size: { type: String, required: [true, 'Size is required.'], enum: { values: SIZES, message: 'Pick a valid size.' } },
    Type: { type: String, required: [true, 'Type is required.'], enum: { values: TYPES, message: 'Pick a valid type.' } },
    Alignment: { type: String, required: [true, 'Alignment is required.'], trim: true, maxlength: [40, 'Alignment is too long (40 max).'] },

    STR: abilityScore('STR'),
    DEX: abilityScore('DEX'),
    CON: abilityScore('CON'),
    INT: abilityScore('INT'),
    WIS: abilityScore('WIS'),
    CHA: abilityScore('CHA'),

    Health_Points: { type: Number, required: [true, 'Hit points are required.'], min: [1, 'Hit points must be at least 1.'], max: [9999, 'Hit points cannot exceed 9999.'], validate: isInt },
    Armor_Class: { type: Number, required: [true, 'Armor class is required.'], min: [1, 'Armor class must be at least 1.'], max: [30, 'Armor class cannot exceed 30.'], validate: isInt },
    Speed: { type: Number, default: 30, min: [0, 'Speed cannot be negative.'], max: [999, 'Speed cannot exceed 999.'], validate: isInt },
    Saving_Throws: { type: Number, default: 0, min: [-5, 'Saving throw bonus cannot be below -5.'], max: [20, 'Saving throw bonus cannot exceed 20.'], validate: isInt },
    Challenge_Rating: {
      type: Number,
      required: [true, 'Challenge rating is required.'],
      validate: {
        validator: (v) => CHALLENGE_RATINGS.includes(v),
        message: 'Challenge rating must be 0, 1/8, 1/4, 1/2 or 1-30.',
      },
    },

    Abilities_Innate: { type: String, default: '', trim: true, maxlength: [4000, 'Abilities text is too long (4000 max).'] },
    Languages: { type: String, default: '', trim: true, maxlength: [500, 'Languages text is too long (500 max).'] },
    Senses: { type: String, default: '', trim: true, maxlength: [500, 'Senses text is too long (500 max).'] },
    Actions: {
      type: [{ type: String, trim: true, maxlength: [1000, 'An action is too long (1000 max).'] }],
      default: [],
      validate: { validator: (a) => a.length <= 20, message: 'No more than 20 actions.' },
    },
    Description: { type: String, default: '', trim: true, maxlength: [4000, 'Description is too long (4000 max).'] },
  },
  { timestamps: true },
);

/* ---------------------------- Encounter ---------------------------- */

const encounterSchema = new mongoose.Schema(
  {
    uid: { type: String, default: () => randomUUID(), unique: true, index: true },
    Author: { type: String, required: [true, 'Author is required.'], match: USERNAME_PATTERN },
    Encounter_Name: { type: String, required: [true, 'Encounter name is required.'], trim: true, maxlength: [80, 'Encounter name is too long (80 max).'] },
    Monsters: {
      type: [
        new mongoose.Schema(
          {
            Monster_uid: { type: String, required: true },
            Name: { type: String, required: true },
            Type: { type: String },
            Challenge_Rating: { type: Number, required: true },
            Count: { type: Number, required: true, min: 1, max: 99, validate: isInt },
          },
          { _id: false },
        ),
      ],
      validate: { validator: (a) => a.length >= 1, message: 'Add at least one monster.' },
    },
    Challenge_Rating_Total: { type: Number, required: true, min: 0 },
  },
  { timestamps: true },
);

/* ----------------- Per-user collections: MON_x / ENC_x ----------------- */

const cache = new Map();

function modelFor(name, schema) {
  if (!cache.has(name)) cache.set(name, mongoose.model(name, schema, name));
  return cache.get(name);
}

export const monsterModel = (author) => modelFor(`MON_${author}`, monsterSchema);
export const encounterModel = (author) => modelFor(`ENC_${author}`, encounterSchema);

export const MONSTER_FIELDS = [
  'Name', 'Size', 'Type', 'Alignment',
  'STR', 'DEX', 'CON', 'INT', 'WIS', 'CHA',
  'Health_Points', 'Armor_Class', 'Speed', 'Saving_Throws', 'Challenge_Rating',
  'Abilities_Innate', 'Languages', 'Senses', 'Actions', 'Description',
];
