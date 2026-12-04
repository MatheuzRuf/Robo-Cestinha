# Robô Cestinha Architecture

## Purpose and architecture status

This document describes the architecture currently implemented in the
repository. All solid arrows represent live, wired integrations; dashed arrows
represent offline/optional artifact paths.

**Current status:** the full end-to-end tournament stack is implemented and
wired to PostgreSQL. An offline ingestion pipeline prepares the 2025–26 NBA
catalog (582 players / 30 teams); the database seed loads eight selected teams
and their 149 players; the FastAPI backend manages sessions, participants,
persisted team claims, single-elimination brackets, deterministic match
simulations (with Heuristic, Legends EV, and Legends MaskablePPO policies),
cached LLM commentary (Pollinations Text API), and neural TTS (`edge-tts`); and
the React 19 frontend renders all five routes (`Home`, `TeamLocker`,
`BracketTree`, `MatchBroadcast`, and `MatchStats`) backed by real API data.

## System overview

```mermaid
flowchart LR
    Sources[NBA Stats & Basketball-Reference]
    Ingestion[Offline ingestion pipeline]
    Files[(data/processed<br/>players.json · teams.json)]
    RLTrain[Offline RL trainer<br/>MaskablePPO]
    Model[(backend/models/<br/>legends-ppo.zip)]
    Seed[Catalog seed<br/>8 teams · 149 players]
    DB[(PostgreSQL 16<br/>8 tables)]
    Engine[Headless 15×7 Engine<br/>StateMachine · Heuristics · Policies]
    Adapter[MatchEngineAdapter<br/>UUIDs & ft <-> Slugs & Grid]
    Domain[Domain Services & Repositories<br/>sessions · teams · bracket · matches]
    Comm[Commentary & TTS Services]
    External[Pollinations Text API<br/>& Microsoft Edge TTS]
    API[FastAPI<br/>6 routers]
    FE[React 19 Frontend<br/>5 pages · Zustand · TanStack Query]

    Sources --> Ingestion --> Files
    Files --> Seed --> DB
    Files -.-> RLTrain -.-> Model
    Model -. "LEGENDS_MODEL_PATH" .-> Adapter

    FE <-->|"REST JSON / MP3"| API
    API --> Domain --> DB
    Domain --> Adapter --> Engine
    API --> Comm --> External
    Comm <--> DB
```

Ingestion, catalog seeding, and RL model training run offline outside request
traffic. During a match simulation, the domain layer reserves a unique
simulation row in PostgreSQL, executes the headless engine in a worker thread
(`asyncio.to_thread`), persists all events and frame chunks in a single
transaction alongside bracket winner advancement, and serves stored simulations
for replay.

## Frontend

```mermaid
flowchart TB
    App[App.tsx<br/>React Router + AppLayout]
    Home[Home<br/>/]
    Locker[TeamLocker<br/>/team-locker]
    Bracket[BracketTree<br/>/bracket-tree]
    Broadcast[MatchBroadcast<br/>/matches/:matchId]
    Stats[MatchStats<br/>/matches/:matchId/stats]
    Shared[Shared components<br/>AppShell · Button · Card · Modal · NbaImage · TrophyShowcase]
    Query[TanStack Query<br/>caching & fetching]
    Stores[Zustand stores<br/>session · team · bracket + Legends modes]
    Services[HTTP services + Audio/SFX<br/>commentary · TTS · Web Audio]
    Replay[useGameFrames + CourtStage<br/>94×50 ft SVG · ball arcs · effects]
    API[FastAPI Backend]

    App --> Home
    App --> Locker
    App --> Bracket
    App --> Broadcast
    App --> Stats

    Home --> Shared
    Locker --> Shared
    Bracket --> Shared
    Broadcast --> Shared
    Stats --> Shared

    Home --> Query --> Services --> API
    Locker --> Query
    Bracket --> Stores --> Services
    Broadcast --> Services
    Broadcast --> Replay
    Stats --> Services
```

- **Stack:** React 19, TypeScript, Vite, React Router, TanStack Query, Zustand,
  Framer Motion, CSS Modules with design tokens (`src/styles/tokens.css`), and
  bilingual i18n (`en-US` / `pt-BR`).
- **`Home`** creates sessions (automatically seeding the 8-team bracket), joins
  sessions by code, lists recent sessions from `localStorage`, and lets owners
  delete or participants leave sessions.
- **`TeamLocker`** displays the 8 tournament teams, NBA logos/headshots via
  `NbaImage`, 12-attribute percentile radar charts (`PlayerStatNet`), and atomic
  team claiming.
- **`BracketTree`** visualizes the 3-round single-elimination bracket
  (Quarterfinals, Semifinals, Final), lets users cycle each side's policy
  (`heuristic` → `legends_ev` → `legends_rl`) on ready matches, supports quick
  simulation or navigation into a match broadcast, and shows tournament
  victory/elimination overlays.
- **`MatchBroadcast`** loads a persisted simulation (`GET /matches/{id}/simulation`)
  or triggers one (`POST /matches/{id}/simulation`), plays frames smoothly on a
  `94 × 50 ft` SVG court (`useGameFrames`, parabolic ball trajectories,
  rim-synced scoring effects, pause/scrub/`1×`/`1.5×`/`2×` speed), preloads
  batched LLM commentary (`POST /commentary/batch`), synthesizes neural speech
  (`POST /commentary/tts` with browser `speechSynthesis` fallback), and renders
  procedural Web Audio arena sound effects.
- **`MatchStats`** derives team/player box scores, 6 match awards (including MVP
  GameScore), score/lead progression, scoring runs, top-16 passing networks, and
  per-player `15 × 7` Gaussian-blurred court heatmaps + shot charts directly
  from the stored simulation.

## Backend and persistence

```mermaid
flowchart TB
    subgraph Request[Per-request composition]
        Depends[FastAPI Depends]
        Factory[ServiceFactory]
        DBSession[AsyncSession]
        Depends --> Factory
        Depends --> DBSession
        Factory --> DBSession
    end

    subgraph HTTP[FastAPI Routers]
        Health["/health"]
        Sessions["/sessions/*"]
        Teams["/team/{hash}/team-locker*"]
        Bracket["/bracket/{hash}"]
        Matches["/matches/{id}/simulation"]
        Commentary["/commentary/batch & /tts"]
    end

    SessionSvc[SessionService & SessionSetupService]
    TeamSvc[TeamLockerService]
    BracketSvc[BracketService]
    MatchSvc[MatchService]
    CommSvc[CommentaryService & CommentaryTtsService]
    Adapter[MatchEngineAdapter]
    Engine[MatchRunner & StateMachine]
    Repos[Repositories<br/>BaseRepository]
    Database[(PostgreSQL 16)]
    ExtAI[Pollinations & Edge TTS]

    Health --> DBSession --> Database
    Factory --> Sessions --> SessionSvc --> Repos --> Database
    Factory --> Teams --> TeamSvc --> Repos
    Factory --> Bracket --> BracketSvc --> Repos
    Factory --> Matches --> MatchSvc --> Repos
    MatchSvc --> Adapter --> Engine
    Factory --> Commentary --> CommSvc --> ExtAI
    CommSvc --> Repos
```

- **Strict one-way dependencies:** `api → domain → db`, and `domain → engine`.
  The `engine/` and `data_ingestion/` packages never import FastAPI, SQLAlchemy,
  sessions, or users.
- **`api/factories.py`** is the request-scoped composition root: `ServiceFactory`
  instantiates repositories, services, `MatchEngineAdapter`, and commentary
  services using the request's `AsyncSession` and frozen `Settings`.
- **`core/secrets.py` & `core/config.py`** isolate all environment access behind
  `SecretsProvider` and a frozen `Settings` dataclass (`DATABASE_URL`,
  `API_CORS_ORIGINS`, `MAX_SIMULATION_ITERATIONS`, `LEGENDS_MODEL_PATH`).
- **Concurrency & integrity guarantees:**
  - Joining a session locks the session row (`SELECT ... FOR UPDATE`) and enforces
    `uq_users_session_join_sequence`.
  - Claiming a team locks the session and enforces `uq_users_session_team (session_id, team_id)`.
  - Starting a match simulation inserts a unique `status="running"` record in
    `match_simulations` (`match_id UNIQUE`) before offloading CPU execution to
    `asyncio.to_thread`, preventing duplicate simulations (`409 match_already_simulated`).
  - Completion persists `match_events`, `match_frame_chunks`, final match scores,
    winner, and next-match bracket advancement in a single atomic transaction.

## Implemented data model (8 tables)

Managed via Alembic migrations (`backend/alembic/versions/0001` through `0009`).

```mermaid
erDiagram
    TEAMS ||--o{ PLAYERS : has
    SESSIONS ||--o{ USERS : contains
    USERS ||--o| SESSIONS : owns
    TEAMS o|--o{ USERS : claimed_by
    SESSIONS ||--o{ MATCHES : organizes
    TEAMS o|--o{ MATCHES : "home / away / winner"
    MATCHES o|--o| MATCHES : "next_match_id"
    MATCHES ||--o| MATCH_SIMULATIONS : "1:0..1"
    MATCH_SIMULATIONS ||--o{ MATCH_EVENTS : records
    MATCH_SIMULATIONS ||--o{ MATCH_FRAME_CHUNKS : stores

    TEAMS {
        uuid id PK
        string catalog_id UK
        string name
        string abbreviation
        int nba_team_id
        string season
        json team_stats
    }
    PLAYERS {
        uuid id PK
        string catalog_id UK
        uuid team_id FK
        string name
        int nba_player_id
        string position
        string position5
        bool is_starter
        json attributes
    }
    SESSIONS {
        uuid id PK
        string hash UK
        string name
        uuid owner_id FK
    }
    USERS {
        uuid id PK
        uuid session_id FK
        int join_sequence
        string name
        uuid team_id FK
    }
    MATCHES {
        uuid id PK
        uuid session_id FK
        int round
        int slot_in_round
        uuid home_team_id FK
        uuid away_team_id FK
        uuid winner_team_id FK
        uuid next_match_id FK
        string next_match_slot
        string status
        int home_score
        int away_score
    }
    MATCH_SIMULATIONS {
        uuid id PK
        uuid match_id FK
        string status
        int iterations_limit
        int iterations_completed
        int overtime_iterations
        string termination_reason
        int random_seed
        string engine_version
        json legends_sides
        string policy_version
        json commentaries
        datetime started_at
        datetime completed_at
    }
    MATCH_EVENTS {
        uuid id PK
        uuid simulation_id FK
        int sequence
        int iteration
        string type
        uuid team_id
        uuid player_id
        uuid target_player_id
        json payload
    }
    MATCH_FRAME_CHUNKS {
        uuid id PK
        uuid simulation_id FK
        int chunk_index
        int first_iteration
        int frame_count
        json frames
    }
```

- `match_frame_chunks` batches frames into chunks of 100 (`FRAME_CHUNK_SIZE`) to
  avoid one row per frame/player.
- `match_simulations.commentaries` caches generated LLM commentary keyed by
  locale (`en-US` / `pt-BR`) so repeat viewers reuse stored narration without
  calling Pollinations again.

## Patterns and responsibilities

- **Repository (`BaseRepository`):** `SessionRepository`, `TeamRepository`,
  `BracketRepository`, and `MatchRepository` own all SQLAlchemy queries and
  transaction boundaries.
- **Service Layer:** `SessionService`, `SessionSetupService`,
  `TeamLockerService`, `BracketService`, `MatchService`, `CommentaryService`,
  and `CommentaryTtsService` own business rules without importing FastAPI or
  touching `AsyncSession` directly.
- **Factory & DI:** `ServiceFactory` wires per-request dependencies cleanly.
- **Adapter (`MatchEngineAdapter`):** translates between PostgreSQL UUIDs /
  `94 × 50 ft` court coordinates and engine catalog slugs / `15 × 7` grid cells.
- **Strategy (`ActionPolicy`):** decouples offensive decision-making
  (`HeuristicPolicy`, `LegendsPolicy`, `TrainedLegendsPolicy`) from possession
  resolution inside `StateMachine`.
- **State Machine:** `StateMachine.resolve_next_transition()` executes one
  atomic game transition per frame, handling kickoff resets, inbound passes,
  passes, dribbles, shots, assists, rebounds, fouls, turnovers, stamina decay,
  and off-ball repositioning.

## Simulation engine & policies

```mermaid
flowchart LR
    Adapter[MatchEngineAdapter] --> Entities[LivePlayer · LiveTeam · GameState]
    Entities --> Runner[MatchRunner.run_simulation]
    Runner --> Machine[StateMachine.resolve_next_transition]
    Machine --> Policy{ActionPolicy Strategy}
    Policy --> Heur[HeuristicPolicy<br/>heuristic-v1]
    Policy --> EV[LegendsPolicy<br/>legends-ev-v1]
    Policy --> PPO[TrainedLegendsPolicy<br/>legends-ppo-v1]
    Machine --> Rules[heuristics.py & movement.py & clock.py]
    Runner --> Result[EngineSimulationResult<br/>frames · events · scores · winner]
```

- **Spatial grid:** `15 × 7` (`105` cells), with `RIM_A = (0, 3)` and
  `RIM_B = (14, 3)`, mapped linearly to NBA `94 × 50 ft` coordinates.
- **Off-ball movement (`movement.py`):** offensive lane spacing, 1-to-1
  defensive pairing with rim protection, and collision-free stepping via greedy
  moves + BFS fallback.
- **Spatial realism (`heuristics.py`):** on-ball steals/fouls require a defender
  within `1.05` cells; pass interceptions require defenders within `0.72` cells
  of the pass segment (`0.45` cells = direct lane block); shots apply a close-range
  paint bonus (`<= 10 ft`), quadratic range decay beyond the 3-point arc
  (`23.75 ft`), stamina penalty (`< 40%`), and clutch modifier (`Q4/OT`, final
  5 min); rebounds are contested within `4.25` cells of the rim with defensive
  positioning advantage (`2.4×`) and reset the shot clock to `14 s` on offensive
  rebounds.
- **Per-side Legends selection:** `POST /matches/{match_id}/simulation` accepts
  `legendsPolicies` (`{"home": "legends_ev" | "legends_rl", "away": ...}`),
  recording `legendsSides` and `policyVersion` (`heuristic-v1`, `legends-ev-v1`,
  `legends-ppo-v1`, or `legends-mixed-v1`). Both `LegendsPolicy` and the PPO
  action mask enforce `can_shoot_from_position` to block unforced backcourt
  heaves outside desperation (`<= 2 s`), final game seconds (`<= 10 s`), or
  clutch time.
- **Sudden-death overtime:** `run_simulation(max_iterations)` runs exactly
  `max_iterations` transitions (default `1000`) and, if tied, continues in
  overtime (`overtime_started`) until one team scores (`overtime_score`).

## Ingestion and catalog

```mermaid
flowchart LR
    NBA[stats.nba.com<br/>nba_api] --> Fetch[Stage 1: Fetch<br/>data/raw/2025_26/]
    BBRef[Basketball-Reference<br/>saved HTML] --> Derive
    Fetch --> Derive[Stage 2: Derive<br/>12 normalized attributes]
    Derive --> Validate[Pydantic contract gate]
    Validate --> Files[(data/processed/)]
    Files --> Seed[db/seed.py<br/>8 teams · 149 players] --> DB[(PostgreSQL 16)]
    Files --> RL[train_legends_rl.py] --> Model[(legends-ppo.zip)]
```

The pipeline separates network fetching (`fetch.py`) from offline derivation
(`derive.py`) and validates all schemas and bidirectional roster integrity before
writing outputs. `backend/src/app/db/seed.py` re-validates `players.json` and
`teams.json` and seeds `bkn`, `nyk`, `bos`, `gsw`, `okc`, `lal`, `den`, and
`phi` into PostgreSQL.
