# Robô Cestinha — Backlog

High-level backlog organized by user-facing area plus the engine/backend work underneath it. Updated against the repository on **2026-12-04**.

Status flags: `[x]` done, `[~]` partially implemented / simplified, `[ ]` out of current scope / future work.

## Foundations

- [x] `F-01` Design system: tokens (`tokens.css`), shared components (`AppShell`, `Button`, `Card`, `Modal`, `NbaImage`, `SegmentedControl`, `TrophyShowcase`, `Toast`, etc.)
- [x] `F-02` i18n setup (`en-US`, `pt-BR`) across all 5 pages
- [x] `F-03` Backend project structure, 8 SQLAlchemy models, 9 Alembic migrations + merge head
- [x] `F-04` Catalog seeded from data ingestion (8 NBA teams, 149 players; idempotent `app.db.seed` run by `make bootstrap`)
- [x] `F-05` Architecture docs, frontend/backend conventions (`AGENTS.md`), OpenAPI spec, academic LaTeX report (`reports/main.tex` → `reports/main.pdf`)
- [x] `F-06` Data ingestion pipeline (`nba_api` + Basketball-Reference 5-position mapping, Pydantic contract gate; 582 players / 30 teams in `data/processed/`)

## Simulation Engine & AI Policies

- [x] `SE-01` Core game loop / clock management (`GameClock`, 12-min periods, 24s / 14s shot clock, sudden-death overtime in `run_simulation`)
- [x] `SE-02` Transition-level possession state machine (`StateMachine.resolve_next_transition`, post-score `kickoff` + `inbound_pass` two-step reset)
- [x] `SE-03` Shot selection heuristics & spatial range gating (`decide_handler_action`, `can_shoot_from_position`, shot-clock urgency & desperation)
- [x] `SE-04` Shot outcome resolution (`shot_make_probability`: paint bonus, quadratic range decay beyond `23.75 ft`, fatigue penalty, clutch modifier)
- [x] `SE-05` Passing / ball movement logic (`resolve_pass_teammate`, trajectory segment interception in `resolve_pass_outcome`, protected inbound pass)
- [~] `SE-06` Defensive logic — 1-to-1 defensive pairing, rim protection, spatial steals & pass lane interceptions implemented; defender shot-contest penalty and blocks not yet resolved
- [~] `SE-07` Turnovers & fouls — pass interceptions, on-ball strips, shot-clock violations, and idle fouls (`FOUL_DRAWN`) implemented; free throws (`ft_pct`) and foul-out exclusions not implemented
- [x] `SE-08` Rebounding logic (`resolve_rebound`: `4.25`-cell rim radius, `2.4×` defensive advantage, `14s` offensive rebound reset)
- [~] `SE-09` Player fatigue & substitutions — continuous stamina decay (`0.0005/s`, `1.35×` for handler, floor `0.20`) and shooting fatigue penalty implemented; bench substitutions and timeouts not implemented
- [~] `SE-10` Mapping player attributes → in-game behavior — 9 of 12 player attributes drive heuristics directly (`block_rate` in RL obs/UI, `ft_pct`/`assist_rate` in DB/UI; `MatchEngineAdapter` passes placeholder `team_stats`)
- [x] `SE-11` Offensive AI policies (`ActionPolicy` Strategy): `HeuristicPolicy` (`heuristic-v1`), `LegendsPolicy` EV (`legends-ev-v1`), and `TrainedLegendsPolicy` `MaskablePPO` (`legends-ppo-v1`, 200k timesteps, `legends-mixed-v1` per-side mix)
- [x] `SE-12` Engine output shaped as `SimulationFrame` / `SimulationEvent`, persisted into `match_simulations`, `match_events`, and `match_frame_chunks` (100-frame chunks)

## Session Setup & Identity

- [x] `SI-01` Backend: create named session, owner, and pre-generate 8-team bracket transactionally (`POST /sessions`)
- [x] `SI-02` Backend: join session (`POST /sessions/{hash}/join`), list/leave participants, delete session (`DELETE /sessions/{hash}`), atomic team claim
- [x] `SI-03` Frontend: Home page fully wired to backend API (create/join/recent sessions, leave/delete actions)
- [x] `SI-04` Frontend: per-browser participant identity & display name stored in `localStorage`
- [x] `SI-05` Concurrency safety: `SELECT ... FOR UPDATE` locks + unique constraints (`uq_users_session_join_sequence`, `uq_users_session_team`, `match_id UNIQUE` on `match_simulations`)

## Team Selection

- [x] `TS-01` Team Locker page (`/team-locker`) — browse 8 seeded NBA teams, rosters, NBA logos/headshots, 12-attribute percentile radar chart (`PlayerStatNet`)
- [x] `TS-02` Claim a team via `POST /team/{hash}/team-locker/claim`; locked in atomically once confirmed
- [x] `TS-03` Live availability badges (`available` / `locked_by_you` / `locked_by_other`) for late joiners

## Tournament Bracket

- [x] `TB-01` Bracket Tree page (`/bracket-tree`) — 3-round single-elimination tree (Quarterfinals, Semifinals, Final)
- [x] `TB-02` Locked/ready/finished states, scores, user team highlight, tournament celebration/elimination overlays
- [x] `TB-03` Navigate into match broadcast or post-match stats, quick-simulate matches, and toggle per-side Legends mode (`Heuristic` / `Legends EV` / `Legends RL`)

## Match Broadcast, Commentary & Voice

- [x] `LB-01` Match Broadcast page (`/matches/:matchId`) — `94 × 50 ft` 2D SVG court, parabolic ball arcs, rim-synced scoring/3PT effects, scoreboard, play-by-play, pause/scrub/`1×`/`1.5×`/`2×` speed
- [x] `LB-02` Match persistence & replay architecture — `MatchService` + `MatchEngineAdapter` + `MatchRepository` simulate once, persist frames/events, advance bracket winner, and serve via `POST`/`GET /matches/{id}/simulation`
- [x] `LB-03` Persisted-frame playback via `useGameFrames` (supersedes initial SSE streaming design)
- [x] `LB-04` AI Commentary & Neural Voice — `POST /commentary/batch` (Pollinations Text API with PostgreSQL + `localStorage` cache & localized fallbacks), `POST /commentary/tts` (`edge-tts` MP3 with LRU cache & `speechSynthesis` fallback), and procedural Web Audio SFX

## Match Replay & Post-Match Analytics

- [x] `MR-01` Persisted replay directly on `/matches/:matchId` with viewer progress tracking (Watch / Resume / Replay)
- [x] `MR-02` Post-match analytics page (`/matches/:matchId/stats`) — 6 awards (MVP GameScore + 5 trophies), score progression, lead margins & scoring runs, top-16 passing network, sortable box scores, and `15 × 7` court heatmaps + shot charts

## Quality & Ops

- [x] `QO-01` Backend test coverage: 24 pytest suites (`backend/tests/`) covering core, DB models/seed, repositories, services, adapter, API routers/schemas, engine physics/kickoff/spatial realism/RL features
- [~] `QO-02` Frontend quality checks: TypeScript build (`npm run build`), `oxlint` (`npm run lint`), Prettier (`format:check`), plus 7 unit test files in `frontend/tests/` (missing a configured `npm test` TS loader script in `package.json`)
