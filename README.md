# Monster Maker

D&D monster builder: create/edit/delete monsters, group them into encounters (combined CR is tallied), and let Gemini fill in the blanks.

## Run locally

```bash
npm install
npm run dev        # runs: npx netlify-cli dev  (CLI is not a dependency)
```

Open the URL Netlify prints (usually http://localhost:8888). `.env` is loaded automatically.

## Deploy

1. Push to GitHub (`.env` is git-ignored).
2. Netlify dashboard > Add new site > Import from Git. Build settings come from `netlify.toml` (publish `public`, functions `netlify/functions`; no build command).
3. Site configuration > Environment variables: add `MONGODB_URI` and `GEMINI_API_KEY` (optionally `GEMINI_MODEL`).
4. Atlas > Network Access: allow `0.0.0.0/0` (Netlify functions have no fixed IP).

## API (GET and POST only)

| Method | Path | Purpose |
| --- | --- | --- |
| GET | `/api/monsters?author=&q=&type=&size=&minCr=&maxCr=&sort=` | Browse monsters |
| GET | `/api/encounters?author=&q=&sort=` | Browse encounters |
| POST | `/api/monsters` | Create monster |
| POST | `/api/monsters/update` | Update (body has `uid`) |
| POST | `/api/monsters/delete` | Delete (body has `uid`) |
| POST | `/api/encounters`, `/update`, `/delete` | Same for encounters |
| POST | `/api/generate` | Gemini fills blank fields (nothing is saved) |

## Data

Database `Dungeon_Filler`. Each user gets `MON_<name>` and `ENC_<name>` collections.
