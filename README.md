# Robô Cestinha — Predictive Basketball Simulator

Statistical basketball tournament simulator (MC 857 course project, by Team Robô
Cestinha). Single-elimination 8-team NBA tournaments: a possession-level spatial
state machine resolves plays from **real 2025–26 NBA player statistics**, with
pluggable offensive policies (**Heuristic**, **Legends Expected-Value**, and
**Legends MaskablePPO Reinforcement Learning**), AI play-by-play commentary,
neural text-to-speech narration, a 2D animated court broadcast, and post-match
analytics.

Detailed per-module references live in [`docs/`](docs/) and the compiled
academic report lives in [`reports/main.pdf`](reports/main.pdf)
([`reports/main.tex`](reports/main.tex)). This README covers how the pieces fit
together and **how to run the app**.

## Architecture in one paragraph

A **React 19 + Vite + TypeScript** frontend (`frontend/`, using TanStack Query,
Zustand, React Router, and Framer Motion) renders all five routes — Home, Team
Locker, Bracket Tree, Match Broadcast (2D SVG court, parabolic ball arcs,
scoreboard, play-by-play, live commentary, neural voice + Web Audio sound
effects), and Post-Match Stats (trophies, score progression, passing network,
court heatmaps). A **FastAPI** backend (`backend/`) owns sessions, participants,
team claims, bracket progression, match simulation persistence, LLM commentary
caching (Pollinations Text API), and neural TTS (`edge-tts`). The headless
simulation engine (`backend/src/app/engine/`) simulates matches on a `15 × 7`
spatial grid with pluggable `ActionPolicy` implementations (`HeuristicPolicy`,
`LegendsPolicy`, `TrainedLegendsPolicy`). **PostgreSQL 16** (Docker) persists
the seeded team/player catalog plus sessions, brackets, simulations, events,
frame chunks, and cached commentary. An offline data pipeline
(`backend/src/app/data_ingestion/`) ingests 2025–26 NBA stats and
Basketball-Reference positions into `data/processed/`.

## Repository layout

```text
backend/                  FastAPI app (Python 3.11.9 via .python-version)
├── src/app/
│   ├── api/              Thin FastAPI routers, Pydantic schemas, ServiceFactory DI
│   ├── core/             Frozen Settings & SecretsProvider (sole env reader)
│   ├── db/               Async SQLAlchemy 2 models (8 tables) & catalog seed
│   ├── domain/           Services + repositories (sessions, teams, bracket, matches, commentary)
│   ├── engine/           Headless 15×7 spatial simulator, heuristics, EV & PPO policies
│   └── data_ingestion/   Offline NBA 2025–26 data pipeline (fetch/derive/validate)
├── models/               Trained MaskablePPO artifact (legends-ppo.zip + legends-ppo.json)
├── scripts/              bootstrap / dev / migrate / reset-db / train_legends_rl / benchmark_legends
├── alembic/              Database migrations (9 versions + merge head)
├── tests/                24 pytest suites (API, domain, DB, core, engine, RL, spatial realism)
├── openapi.yaml          OpenAPI 3.0.3 specification
└── docker-compose.yml    PostgreSQL 16 (exposed on localhost:5434)
frontend/                 React 19 + Vite + TypeScript app
├── src/pages/            Home, TeamLocker, BracketTree, MatchBroadcast, MatchStats
├── src/components/       Shared UI (AppShell, Button, Card, Modal, NbaImage, TrophyShowcase, …)
├── src/services/         HTTP API clients, commentary TTS/audio player, Web Audio SFX
├── src/stores/           Zustand stores (session, team, bracket + per-side Legends mode)
├── src/styles/tokens.css Design tokens (colors, spacing, elevation, typography)
├── src/lib/i18n/         en-US / pt-BR locale files
└── tests/                7 unit test files (ball flight, commentary, fact extractor, celebration)
data/processed/           Committed catalog outputs (players.json, teams.json, …)
docs/                     Architecture, engine, RL/policies, API contract, statistics, ingestion, backlog
reports/                  LaTeX report (main.tex, references.bib) and compiled main.pdf
plan.md                   Implementation plan with current phase status
PRESENTATION_GUIDE.md     End-to-end study & defense guide
Makefile                  bootstrap / dev / migrate / reset-db / format / stop / report / train-rl
```

`backend/AGENTS.md` and `frontend/AGENTS.md` describe the coding conventions for
each half (layering rules, CSS Modules + tokens, i18n, etc.).

## Project status

Full per-item status lives in [`plan.md`](plan.md) and
[`docs/BACKLOG.md`](docs/BACKLOG.md); summary:

| Phase | Title | Status |
|---|---|---|
| A | Data contracts & scaffolding | ✅ done (Pydantic v2 + SQLAlchemy + Alembic migrations) |
| B | Data acquisition & cleaning | ✅ done (582 players / 30 teams, 2025–26; 8 teams / 149 players seeded) |
| C | Engine core (state machine & policies) | ✅ done — 15×7 spatial grid, rebounding, kickoff/inbound, sudden-death OT, EV & MaskablePPO Legends policies *(free throws, subs, timeouts out of current scope)* |
| D | Full app (React + FastAPI + Postgres) | ✅ done — all 5 routes wired end-to-end to PostgreSQL-backed FastAPI endpoints |
| E | 2D court visualization & analytics | ✅ done — SVG 94×50 ft replay, parabolic ball arcs, rim-synced effects, pause/scrub/speed, post-match stats & heatmaps |
| F | LLM narration & voice | ✅ done — Pollinations Text API with DB/local cache + `edge-tts` neural voice + Web Audio SFX + graceful fallbacks |
| G | Tournament bracket | ✅ done — 8-team single-elimination tree, per-side Legends selector (Heuristic / EV / RL), quick simulate, automatic winner advancement |
| H | Testing, docs & polish | ✅ done — 24 backend pytest suites, 7 frontend test files, UI polish, full docs & compiled LaTeX report |

## Prerequisites

- **uv** — Python project manager (installs Python `3.11.9` per `.python-version`, `requires-python >= 3.11`).
- **Docker** with `docker compose` — runs the PostgreSQL 16 container.
- **Node.js ≥ 20.19 + npm ≥ 10** — for the frontend.
- *(Optional)* **TeX Live / `latexmk`** — to recompile `reports/main.pdf` via `make report`.

## Running the app

### 1. First-time setup & launch

```bash
# First time only: creates backend/.env from .env.example, runs uv sync,
# starts PostgreSQL 16, applies Alembic migrations, and seeds the 8 NBA teams
make bootstrap

# First time only: install frontend dependencies
npm --prefix frontend ci

# Every dev session afterwards: starts FastAPI (:8000) and Vite (:5173) together
make dev
```

Verify everything is running:

- Health check: `curl http://localhost:8000/health` → `{"status":"ok"}`
- Interactive API docs: <http://localhost:8000/docs> (OpenAPI at `/openapi.json`)
- Frontend UI: <http://localhost:5173>

> **Seeding details:** `make bootstrap` runs `uv run python -m app.db.seed`
> automatically. It validates `data/processed/teams.json` and `players.json` and
> loads the eight tournament teams (`bkn`, `nyk`, `bos`, `gsw`, `okc`, `lal`,
> `den`, `phi`) and their 149 players (idempotent — skips if teams already
> exist). To wipe and re-seed: `make reset-db` followed by
> `cd backend && uv run python -m app.db.seed`.

> **Legends RL (PPO) support:** `backend/models/legends-ppo.zip` is committed in
> the repository and used by default when a user toggles **Legends RL** in the
> Bracket Tree (install the optional RL dependencies with `uv sync --extra rl`
> so `sb3-contrib` and `gymnasium` are available). If the model file is missing,
> `legends_rl` selections automatically fall back to **Legends EV**.

### 2. Frontend routes

Open <http://localhost:5173>:

| Route | Page | What it does |
|---|---|---|
| `/` | Home | Create a tournament session (auto-seeds an 8-team bracket) or join via code |
| `/team-locker` | Team Locker | Inspect the 8 NBA rosters & 12-attribute radar charts and claim an available team |
| `/bracket-tree` | Bracket Tree | View the 3-round bracket, cycle per-side Legends mode (Heuristic / EV / RL), quick-simulate, or open a match |
| `/matches/:matchId` | Match Broadcast | Run or replay persisted frames on the 2D SVG court with LLM commentary, neural TTS voice, and sound effects |
| `/matches/:matchId/stats` | Match Stats | Post-match trophies (MVP + 5 awards), score progression, lead runs, passing network, box score, and 15×7 court heatmaps |

### 3. Makefile targets

| Target | What it does |
|---|---|
| `make bootstrap` | Create `backend/.env` from `.env.example`, `uv sync`, `docker compose up -d db`, `alembic upgrade head`, seed catalog |
| `make dev` | Start PostgreSQL if needed, then run FastAPI (`:8000`) and Vite (`:5173`) together |
| `make migrate` | Run `alembic upgrade head` |
| `make reset-db` | `docker compose down -v` (wipes volume), recreate container, and run migrations |
| `make format` / `format-check` | Format or check `backend/` with `ruff format` |
| `make stop` | Stop the DB container and kill `uvicorn` |
| `make report` / `report-clean` | Compile `reports/main.tex` → `reports/main.pdf` via `latexmk` (and clean aux files) |
| `make train-rl` | Train `MaskablePPO` (200k timesteps, 30 eval runs) and export `backend/models/legends-ppo.{zip,json}` |

## Testing & verification

```bash
# Backend unit & API integration tests (24 suites)
uv run --extra dev pytest backend/tests

# Backend lint & formatting
uv run --extra dev ruff check backend
make format-check

# Frontend type-check, production build & lint
npm --prefix frontend run build
npm --prefix frontend run lint
npm --prefix frontend run format:check
```

*(Frontend also contains 7 `node:test` files under `frontend/tests/` covering
ball flight, commentary scheduling/audio/voice, fact extraction, and tournament
celebration.)*

## Frontend tour

Stack: **React 19 + TypeScript + Vite**, CSS Modules (`*.module.css`, colors and
spacing via `var(--…)` tokens in `src/styles/tokens.css`), **TanStack Query**
for server state/caching, **Zustand** for session/team/bracket stores, **React
Router**, **Framer Motion** for animations, and a custom **i18n** layer
(`en-US` / `pt-BR`).

- **Routing** — declared in `frontend/src/App.tsx`. Global nav covers Home, Team
  Locker, and Bracket; match pages show a compact “Back to Bracket” action.
- **Broadcast & Audio** — `MatchBroadcast` fetches or triggers a persisted
  simulation (`GET`/`POST /matches/{matchId}/simulation`), animates `94 × 50 ft`
  frames with parabolic ball arcs and rim-synced effects, extracts deterministic
  game facts, preloads batched LLM commentary (`POST /commentary/batch`),
  synthesizes neural voice (`POST /commentary/tts` with `speechSynthesis`
  fallback), and plays procedural Web Audio sound effects.
- **Stats** — `MatchStats` derives team/player box scores, 6 trophies (including
  MVP formula), lead progression, scoring runs, top-16 passing network links,
  and per-player court heatmaps + shot charts entirely from persisted frames and
  events.
- **i18n** — every user-facing string lives in both
  `src/lib/i18n/locales/en-US.ts` and `pt-BR.ts`.
- **Conventions** — see [`frontend/AGENTS.md`](frontend/AGENTS.md).

## Backend tour

Stack: **FastAPI + SQLAlchemy 2 (async) + Alembic + PostgreSQL 16**, enforcing a
one-way dependency rule: `api → domain → db`, while `engine/` and
`data_ingestion/` remain completely decoupled from FastAPI, SQLAlchemy,
sessions, and users (see [`backend/AGENTS.md`](backend/AGENTS.md)).

- **API (`api/`)** — `api/main.py` mounts `/health`, `/sessions`, `/bracket`,
  `/team`, `/matches`, and `/commentary` (CORS allows any loopback origin in dev
  plus `API_CORS_ORIGINS`). Routers delegate to request-scoped services via
  `ServiceFactory` (`api/factories.py`). Full specification in
  [`backend/openapi.yaml`](backend/openapi.yaml).
- **Domain (`domain/`)** — `sessions/`, `teams/`, `bracket/`, `matches/`
  (including `MatchEngineAdapter`, which maps DB UUIDs and `0..94 × 0..50 ft`
  coordinates to catalog slugs and `15 × 7` grid cells), and `commentary/`
  (Pollinations LLM batch service + `edge-tts` synthesis with LRU caching).
- **Engine (`engine/`)** — headless `15 × 7` spatial simulator
  (`state_machine.py`, `heuristics.py`, `movement.py`, `clock.py`,
  `match_runner.py`, `policies.py`, `rl_features.py`, `rl_environment.py`,
  `rl_policy.py`). Run standalone demos from `backend/`:
  ```bash
  PYTHONPATH=src uv run python -m app.engine.demo
  PYTHONPATH=src uv run python -m app.engine.visual_demo
  ```
  Compare policies across reproducible seeds:
  ```bash
  PYTHONPATH=backend/src uv run python backend/scripts/benchmark_legends.py \
    --home-team lal --away-team bos --runs 30 --iterations 400
  ```

## Data ingestion pipeline

Lives at `backend/src/app/data_ingestion/` and runs in two decoupled stages:

```bash
# Stage 1 (network fetch if missing) + Stage 2 (derive & validate)
cd backend && uv run python -m app.data_ingestion

# Force re-fetch of raw NBA datasets from stats.nba.com
uv run python -m app.data_ingestion --refresh

# Derive offline from the local raw cache (fails fast if incomplete)
uv run python -m app.data_ingestion --no-fetch
```

1. **Fetch** — ~38 throttled `stats.nba.com` calls saved verbatim to
   `data/raw/2025_26/` (gitignored).
2. **Derive & Validate** — pure offline pandas combining rosters, season totals,
   clutch splits, starter/bench splits, and locally saved Basketball-Reference
   positions (`data/raw/2025_26/bballref_nba_2026_totals.html`, see
   [`docs/statistics.md §7`](docs/statistics.md)). Pydantic validates all
   contracts before writing outputs.

Committed outputs in `data/processed/`:

| File | Contents |
|---|---|
| `players.json` | 582 players (2025–26), 12 normalized attributes, `position5`, `is_starter`, `nba_player_id` |
| `teams.json` | 30 teams: rosters, `nba_team_id`, pace, offensive/defensive ratings |
| `attributes_table.csv` | Raw + derived per-player statistics |
| `data_quality.json` | Coverage and sanity report |

## Environment & secrets

Configuration is loaded exclusively through `backend/src/app/core/secrets.py`
into the frozen `Settings` dataclass (`core/config.py`):

| Variable | Default | Purpose |
|---|---|---|
| `DATABASE_URL` | *(required; set in `.env.example`)* | PostgreSQL connection URI |
| `API_CORS_ORIGINS` | `http://localhost:5173` | Allowed non-loopback CORS origins |
| `MAX_SIMULATION_ITERATIONS` | `1000` | Upper bound on normal-play transitions per match |
| `LEGENDS_MODEL_PATH` | `backend/models/legends-ppo.zip` | Optional override path to a trained `MaskablePPO` `.zip` |

No Docker available? Point `DATABASE_URL` in `backend/.env` to any reachable
PostgreSQL 16+ instance, run `make migrate`, and seed with
`cd backend && uv run python -m app.db.seed`.

## Docs index

- [`reports/main.pdf`](reports/main.pdf) ([`reports/main.tex`](reports/main.tex)) — Academic project report (PT-BR, compiled with `make report`).
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — Current full-stack architecture, data model (8 tables), and design patterns.
- [`docs/api-contract.md`](docs/api-contract.md) & [`backend/openapi.yaml`](backend/openapi.yaml) — REST API and match simulation/commentary contracts.
- [`docs/engine.md`](docs/engine.md) — Simulation engine guide (PT-BR).
- [`docs/heuristics-policies-reinforcement-learning.md`](docs/heuristics-policies-reinforcement-learning.md) — Deep dive into heuristics, Legends EV, Gymnasium env, and MaskablePPO.
- [`docs/reinforcement-learning.md`](docs/reinforcement-learning.md) — Concise RL training, masking, and inference guide (PT-BR).
- [`docs/backend-engine-integration.md`](docs/backend-engine-integration.md) — Match simulation integration, persistence, and adapter architecture.
- [`docs/statistics.md`](docs/statistics.md) — Exact formulas for all 12 player attributes.
- [`docs/data_ingestion.md`](docs/data_ingestion.md) — Pipeline machinery (fetch/derive/validate).
- [`docs/solution-design.md`](docs/solution-design.md) — Original multiplayer design artifact & evolution notes.
- [`docs/BACKLOG.md`](docs/BACKLOG.md) & [`plan.md`](plan.md) — Feature backlog and phase status.
- [`PRESENTATION_GUIDE.md`](PRESENTATION_GUIDE.md) — Complete study and live-demo guide.
- [`backend/AGENTS.md`](backend/AGENTS.md), [`frontend/AGENTS.md`](frontend/AGENTS.md) — Coding conventions per half.
