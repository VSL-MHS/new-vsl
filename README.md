# VSL / My Health School — code

This repository holds two things:

1. **VSL Marketing Dashboard** — `marketing-dashboard/` (React + Vite, deployed on Vercel). See the first section below.
2. **VSL CRM app** — every other folder (admin backend + frontend, funnel apps, squeeze pages, aibot, docs, deploy). See the second section below.

---

# VSL Marketing Dashboard

React and Vite marketing dashboard for My Health School. The application is in `marketing-dashboard/`.

## Run locally

```sh
cd marketing-dashboard
npm ci
npm run dev
```

## Build

```sh
cd marketing-dashboard
npm run build
npm run preview
```

## Deploy on Vercel

- Framework: Vite
- Root directory: `marketing-dashboard`
- Install command: `npm ci`
- Build command: `npm run build`
- Output directory: `dist`

The dashboard currently uses demo data and browser local storage. No backend or environment variables are required.

---

# vsl-funnel — split architecture (local only)

A local separation of the single `vsl-funnel` app into **4 independent projects**:
funnel and admin, each with its own frontend and backend.

> Local-only experiment. **Not** pushed to any git repo, and production
> (doctorfarmer.org on EC2) is untouched. Both backends read the **production
> database** (13.202.225.50) — reads are safe, but a test booking/lead written
> here lands in the production DB.

## Layout

| Project | Port | Talks to | Purpose |
|---|---|---|---|
| `funnel-frontend` | **6001** | funnel-backend (6001→8801) | Landing page / VSL funnel only |
| `funnel-backend`  | **8801** | Postgres | Public API: leads, config, testimonials, slots, payment, media |
| `admin-frontend`  | **6002** | admin-backend (6002→8802) | Admin panel only |
| `admin-backend`   | **8802** | Postgres | Admin API: `/api/admin/*`, staff login, media |

Both backends share the same database, so the admin panel sees the leads the
funnel creates — exactly like the combined app, just as separate services.

## Run

```bash
# backends (each reads .env for DB + PORT)
cd funnel-backend && npm start      # → http://localhost:8801
cd admin-backend  && npm start      # → http://localhost:8802

# frontends
cd funnel-frontend && npm run dev   # → http://localhost:6001
cd admin-frontend  && npm run dev   # → http://localhost:6002
```

Open the **funnel** at http://localhost:6001 and the **admin** at
http://localhost:6002 (log in with the `ADMIN_TOKEN` from `admin-backend/.env`).

## What changed vs the combined app

- `funnel-backend/src/index.js` — dropped the `/api/admin` + staff-login mounts.
- `admin-backend/src/index.js` — kept only `/api/admin/*`, staff login, `/media`, `/health`.
- `funnel-frontend/src/main.jsx` — renders only the funnel (admin source removed).
- `admin-frontend/src/main.jsx` — renders only `<Admin />`.
- Each `vite.config.js` proxies `/api` `/media` `/uploads` to its own backend port.
- Each backend `.env` has a distinct `PORT` (8801 / 8802); DB + Razorpay config copied as-is.
Each backend needs its own `.env` (never committed — see `.gitignore`). At minimum: `DATABASE_URL`, `ADMIN_TOKEN`, `PORT`. See each backend's `src/config.js` for the full list (Razorpay, WATI, WhatsApp/Whapi, Google Sheets export, Meta Conversions API, and — `admin-backend` only — telephony/Smartflo credentials for the telecaller console).

---

CI/CD (production): self-hosted runner on `mhs-prod-apps`, deploys on push to `main`. Discord notifications via repo secret `DISCORD_WEBHOOK_URL`.

CI/CD (staging): GitHub-hosted runner + appleboy/ssh-action, deploys on push to `staging`. Verified working 17 Sep 2026.
