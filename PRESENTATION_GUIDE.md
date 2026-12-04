# Robô Cestinha — Complete Repository & Presentation Study Guide

> [!NOTE]
> **Verified Against Current Codebase (Dec 2026)**
> All documentation (`README.md`, `docs/*`, `backend/openapi.yaml`, `reports/main.tex` / `reports/main.pdf`) and this study guide have been synchronized with the current repository (including per-side Legends EV/RL selection, backcourt shot gating, quadratic 3PT range decay, and the retrained `legends-ppo.zip` model).
> *(Note: `slideshow/full-repo/` remains an earlier milestone slide deck.)*

---

## 1. Executive Summary & The 30-Second Elevator Pitch

---
**Robô Cestinha** (MC857 — UNICAMP) is a full-stack, multiplayer **statistical NBA basketball tournament simulator** with a 2D animated court broadcast, AI play-by-play narration, neural voice synthesis, and an optional Reinforcement Learning (RL) opponent policy.

**What a user actually does end-to-end:**
1. **Create or Join a Session (`/`)**: A host creates a tournament session and gets a shareable code (e.g., `#RC-4821-BKN`). No login/passwords — identity is browser-local and validated against PostgreSQL. Creating a session **automatically seeds an 8-team single-elimination bracket**.
2. **Claim a Team (`/team-locker`)**: Each participant inspects the 8 NBA teams (2025–26 real stats, interactive 12-attribute percentile radar charts) and locks in a unique team (enforced in PostgreSQL via a unique constraint).
3. **Manage the Bracket (`/bracket-tree`)**: Users view the 3-round bracket (4 Quarterfinals → 2 Semifinals → 1 Final), optionally toggle **Legends AI** mode per team on any ready match, and either **Quick Simulate** or **Watch** a match.
4. **Watch the 2D Broadcast (`/matches/:matchId`)**: The server simulates the entire match deterministically on a `15 × 7` spatial grid, persists all frames and semantic events to PostgreSQL, and advances the bracket winner. The frontend plays back the stored frames on an animated SVG court (`94 × 50 ft`) with parabolic ball arcs, rim-synced visual effects, procedural Web Audio arena sound effects, LLM play-by-play commentary, and neural TTS voice narration.
5. **Explore Post-Match Analytics (`/matches/:matchId/stats`)**: Client-side analytics derive 6 match trophies (including MVP GameScore), score progression, lead margins & scoring runs, intra-team passing networks, sortable box scores, and 15×7 court heatmaps with shot charts.


## 2. High-Level System Architecture

```mermaid
flowchart TB
    subgraph Offline["Offline Data & ML Pipelines"]
        NBA["stats.nba.com (nba_api)"] --> Fetch["Stage 1: Fetch (38 CSVs)"]
        BBRef["Basketball-Reference HTML"] --> Derive["Stage 2: Derive + Validate"]
        Fetch --> Derive
        Derive --> Processed["data/processed/ (players.json, teams.json)"]
        Processed --> RLTrain["train_legends_rl.py (MaskablePPO)"]
        RLTrain --> Model["backend/models/legends-ppo.zip"]
    end

    subgraph Backend["Backend (FastAPI + Python 3.11+ / async SQLAlchemy)"]
        API["API Layer (Thin Routers + Pydantic Schemas)"]
        Factory["ServiceFactory (Per-Request DI)"]
        Domain["Domain Services & Repositories"]
        Adapter["MatchEngineAdapter (UUIDs & ft <-> Slugs & Grid)"]
        Engine["Headless Engine (StateMachine, Heuristics, Policies)"]
        CommSvc["CommentaryService + CommentaryTtsService"]

        API --> Factory --> Domain
        Domain --> Adapter --> Engine
        Model -. "LEGENDS_MODEL_PATH" .-> Adapter
        Domain --> CommSvc
    end

    subgraph Storage["PostgreSQL 16 (8 Tables)"]
        DB[("teams, players, sessions, users,\nmatches, match_simulations,\nmatch_events, match_frame_chunks")]
    end

    subgraph External["External Free AI Services"]
        Pollinations["Pollinations Text API (LLM)"]
        EdgeTTS["Microsoft Edge Neural TTS (edge-tts)"]
        NbaCDN["NBA CDN (Logos & Headshots)"]
    end

    subgraph Frontend["Frontend (React 19 + TS + Vite)"]
        UI["5 Pages (Home, TeamLocker, Bracket, Broadcast, Stats)"]
        Stores["Zustand Stores + TanStack Query"]
        Court["2D SVG Court + Framer Motion + Ball Arcs + Web Audio SFX"]
        Voice["FactExtractor + CommentaryVoiceController + AudioPlayer"]

        UI <--> Stores
        UI --> Court
        UI --> Voice
    end

    Processed -->|"seed.py (8 teams, 149 players)"| DB
    Domain <--> DB
    CommSvc --> Pollinations
    CommSvc --> EdgeTTS
    Stores <-->|"REST JSON / MP3"| API
    UI --> NbaCDN
```

### Key Architectural Principles (Great Talking Points for Software Engineering!)
1. **Strict One-Way Dependency Flow (Backend)**: `api → domain → db` and `domain → engine`. The simulation engine (`backend/src/app/engine/`) and data pipeline (`data_ingestion/`) have **zero** imports from FastAPI, SQLAlchemy, sessions, or users. They can run completely headless from the CLI or inside an RL Gymnasium loop.
2. **Adapter Pattern (`MatchEngineAdapter`)**: Bridges the persistence world (PostgreSQL UUIDs, NBA court feet `0..94 × 0..50`) and the simulation world (catalog string slugs like `"lal"`, discrete `15 × 7` grid cells).
3. **Strategy Pattern (`ActionPolicy`)**: Offensive decision-making is pluggable behind a single `ActionPolicy.decide(state, rng) -> ActionDecision` protocol, letting the exact same engine run **Heuristic**, **Expected-Value (EV)**, or **Trained RL (MaskablePPO)** policies.
4. **Single-Gate Secrets (`core/secrets.py`)**: Only `SecretsProvider` is allowed to read environment variables (`os.getenv`), exposed as a frozen `Settings` dataclass in `core/config.py`.
5. **Pre-Simulation + Persisted Replay**: Instead of running real-time WebSockets per viewer, a match is simulated **once** deterministically on the server, persisted to PostgreSQL, and replayed locally by any number of viewers with pause, scrub, speed (`1× / 1.5× / 2×`), and full post-match stats.

---

## 3. Subsystem 1: Data Ingestion & Statistical Modeling

**Location:** [backend/src/app/data_ingestion/](backend/src/app/data_ingestion) | **Docs:** [data_ingestion.md](docs/data_ingestion.md), [statistics.md](docs/statistics.md)

The pipeline converts raw **2025–26 NBA Regular Season** statistics into clean, validated `[0, 1]` simulator attributes using two deliberately decoupled stages:

### Stage 1 — Fetch ([fetch.py](backend/src/app/data_ingestion/fetch.py))
- Executes **~38 throttled calls** against `stats.nba.com` via `nba_api` and saves every response verbatim as CSV under `data/raw/2025_26/` (gitignored):
  - `1×` `CommonAllPlayers` (identity, slugs, current team)
  - `30×` `CommonTeamRoster` (official `G/F/C` positions, height)
  - `2×` `LeagueDashPlayerStats` (`Base` + `Advanced` totals)
  - `1×` `LeagueDashPlayerClutch` (last 5 minutes, ±5 point margin)
  - `2×` `LeagueDashPlayerStats` (`Starters` vs `Bench` minute splits)
  - `2×` `LeagueDashTeamStats` (`Base` + `Advanced` totals)
- **Resilience**: `0.7s` polite delay between calls, up to `4` retries with exponential backoff (`2s → 4s → 8s → 16s`), `30s` timeout. Running with `--no-fetch` executes completely offline from the raw CSV cache.

### Solving the 5-Position Problem ([bballref.py](backend/src/app/data_ingestion/bballref.py))
- NBA's API only gives coarse `G / F / C` positions. Classic 5-position roles (`PG`, `SG`, `SF`, `PF`, `C`) are needed for spatial court spacing and defense pairings.
- Because Basketball-Reference sits behind Cloudflare, the team saves the totals HTML page once manually from a browser (`bballref_nba_2026_totals.html`). A zero-dependency stdlib `HTMLParser` extracts each player's primary position and caches `bballref_positions.json`.
- Unicode NFKD normalization (`normalize.py` — stripping accents, periods, `(TW)`, and `Jr./Sr./II/III/IV` suffixes + 3 manual name aliases) achieved **582 / 582 matched players (0 missing)**.

### Stage 2 — Derive & Validate ([derive.py](backend/src/app/data_ingestion/derive.py), [schemas.py](backend/src/app/data_ingestion/schemas.py))
- Pure offline `pandas` + `numpy`. Drops players with `MIN == 0`.
- **Canonical Team Policy**: Assigns each player to the team from `player_stats.base` (where they logged season minutes) rather than only active rosters, so **57 mid-season waived players** stay attached to valid teams and `teams.json` rosters match `players.json` 1:1.
- **Starter Detection**: `is_starter = (starter_minutes >= bench_minutes)` → **216 starters**, **366 bench**.
- **In-Memory Contract Gate**: Before writing any file, Pydantic v2 (`extra="forbid"`) validates all 12 attributes are in `[0.0, 1.0]`, slug formats, and **bidirectional referential integrity** (every `player.team_id` exists in `teams.json`, every `team.roster` entry exists in `players.json`, and vice versa).

### The 12 Player Attributes (Exact Formulas)

All 12 attributes live in `[0, 1]`. Key constants in [config.py](backend/src/app/data_ingestion/config.py): $K = 10.0$ (shrinkage pseudo-attempts), $\text{FTA factor} = 0.44$, league averages for 2025–26: $\text{avg}_2 \approx 0.550$, $\text{avg}_3 \approx 0.360$, $\text{avg}_{\text{ft}} \approx 0.783$, $\text{team\_poss\_pg} \approx 113.2$.

| # | Attribute | Formula / Source | Intuition & Statistical Trick |
|---|---|---|---|
| 1 | `two_pt_pct` | $\dfrac{2\text{PM} + K\cdot\text{avg}_2}{2\text{PA} + K}$ (where $2\text{PM}=\text{FGM}-\text{FG3M}$) | **Empirical Bayes shrinkage** ($K=10$) prevents a player who went 1-for-1 from becoming a 100% shooter! |
| 2 | `three_pt_pct` | $\dfrac{\text{FG3M} + K\cdot\text{avg}_3}{\text{FG3A} + K}$ | Same Empirical Bayes shrinkage toward league 3PT average (~36%). |
| 3 | `ft_pct` | $\dfrac{\text{FTM} + K\cdot\text{avg}_{\text{ft}}}{\text{FTA} + K}$ | Empirical Bayes shrinkage toward ~78.3%. *(Stored in DB/UI; not yet used in engine since FTs aren't simulated.)* |
| 4 | `turnover_rate` | $\text{clip}\!\left(\dfrac{\text{TOV}}{\text{FGA} + 0.44\cdot\text{FTA} + \text{TOV}}, 0, 0.5\right)$ | Turnovers per individual used possession (standard basketball $0.44$ FTA possession weight). |
| 5 | `usage_rate` | $\text{clip}(\text{USG\_PCT}, 0, 1)$ | Directly from NBA Advanced stats (share of team plays finished by the player). |
| 6 | `foul_rate` | $\text{clip}\!\left(\dfrac{\text{PF}/\text{GP}}{\text{team\_poss\_pg}\cdot(\text{min\_pg}/48)}, 0, 1\right)$ | Personal fouls per defended possession. |
| 7 | `steal_rate` | $\text{clip}\!\left(\dfrac{\text{STL}/\text{GP}}{\text{team\_poss\_pg}\cdot(\text{min\_pg}/48)}, 0, 1\right)$ | Steals per defended possession. |
| 8 | `block_rate` | $\text{clip}\!\left(\dfrac{\text{BLK}/\text{GP}}{\text{team\_poss\_pg}\cdot(\text{min\_pg}/48)}, 0, 1\right)$ | Blocks per defended possession. *(Used in RL observation vector and UI radar; not in shot heuristic.)* |
| 9 | `rebound_rate` | $\text{clip}(\text{OREB\_PCT}, 0, 1)$ | Offensive rebound % from NBA Advanced stats. |
| 10 | `assist_rate` | $\text{clip}\!\left(\dfrac{\text{AST}/\text{GP}}{\max(\text{Team FGM/GP} - \text{Own FGM/GP}, 0.5)}, 0, 1\right)$ | Share of teammates' made baskets assisted by this player. *(Stored in DB/UI; engine credits `last_passer_id` directly.)* |
| 11 | `stamina` | $\text{clip}\!\left(0.55 + 0.45\cdot\text{clip}\!\left(\frac{\text{min\_pg}}{38}, 0, 1\right) - \text{age\_pen}, 0, 1\right)$ | Workload base (`0.55..1.00`, saturates at 38 min/g) minus age penalty (`0.005/yr` above age 34, max `-0.10`). |
| 12 | `clutch_factor` | $\text{clip}\!\left(0.5 + 2.0\cdot(\text{FG\%}_{\text{clutch}} - \text{FG\%}_{\text{all}})\cdot\text{clip}\!\left(\frac{\text{CL\_FGA}}{50}, 0, 1\right), 0, 1\right)$ | Centered at `0.5` (neutral). Weighted by clutch sample size (413/582 players had clutch attempts; 169 get `0.5`). |

**Dataset Totals ([data_quality.json](data/processed/data_quality.json)):**
- Processed catalog: **30 NBA teams**, **582 active players** (76 flagged with `< 10 GP`), exported to `players.json`, `teams.json`, `attributes_table.csv`, and `data_quality.json`.
- Seeded into PostgreSQL ([seed.py](backend/src/app/db/seed.py)): **8 teams** (`BKN`, `NYK`, `BOS`, `GSW`, `OKC`, `LAL`, `DEN`, `PHI`) = **149 players**, matching the 8-team tournament bracket.

---

## 4. Subsystem 2: The Headless Spatial Basketball Engine

**Location:** [backend/src/app/engine/](backend/src/app/engine)

### 4.1 Court Grid Geometry ([grid.py](backend/src/app/engine/grid.py))
- **Discrete Grid**: `15 × 7` (`x ∈ [0, 14]`, `y ∈ [0, 6]`, **105 cells**). *(Note: old `docs/engine.md` mentions 10×5, but actual code is 15×7.)*
- **Rims**: Home defends `RIM_A = (0, 3)` and attacks `RIM_B = (14, 3)`. Away attacks `RIM_A`.
- **Linear Mapping to NBA Court Feet (`94 × 50 ft`)**:
  $$x_{\text{ft}} = \text{round}\!\left(x \cdot \frac{94}{14}\right), \qquad y_{\text{ft}} = \text{round}\!\left(y \cdot \frac{50}{6}\right)$$
  Left hoop is at `(5.25, 25.0) ft`, right hoop at `(88.75, 25.0) ft`.
- **3-Point Line**: Euclidean distance in feet from `grid_to_court_ft(pos)` to the target hoop `>= 23.75 ft`.
- **Max Normal Shot Range**: `31.0 ft` (beyond this, heuristic refuses to shoot unless shot clock `<= 2.0s`, and heave accuracy decays steeply).
- **Spatial Realism Thresholds (in grid cells)**:
  - On-ball steal radius: `1.05` cells (orthogonal neighbors)
  - Pass interception lane width: `0.72` cells (`0.45` cells = direct blocker!)
  - Rebound eligibility radius: `4.25` cells from target rim

### 4.2 Entities & Stamina ([entities.py](backend/src/app/engine/entities.py))
- **`LiveTeam`**: Picks 5 starters (`is_starter == True`, padded from bench if `< 5`). Selects initial ball handler weighted by `usage_rate`.
- **`LivePlayer`**: Starts with `current_stamina = attributes.stamina`. Every transition decays stamina:
  $$\text{stamina}_{\text{new}} = \max\!\left(0.20,\; \text{stamina} - 0.0005 \cdot \Delta t \cdot m\right)$$
  where $m = 1.35$ for the active ball handler and $m = 1.0$ for other on-court players. Once `current_stamina < 0.40`, shooting accuracy drops!
- **`GameState`**: Tracks both `LiveTeam`s, `GameClock`, `possession_team_id`, `active_handler_id`, `last_passer_id`, and kickoff flags (`pending_kickoff`, `awaiting_inbound`).

### 4.3 State Machine & Transition Lifecycle ([state_machine.py](backend/src/app/engine/state_machine.py), [match_runner.py](backend/src/app/engine/match_runner.py))

In production (`MatchRunner.run_simulation(max_iterations=1000)`), a match advances **one atomic transition (frame) at a time** for `max_iterations` steps (default `1000` frames). If tied after `max_iterations`, it enters **sudden-death overtime** (`overtime_started`) until the tie breaks (`termination_reason = "overtime_score"`). Whenever `game_clock_remaining < 60.0s`, `_refill_clock()` starts the next 12-minute period and resets players to tip-off center formation.

```mermaid
stateDiagram-v2
    [*] --> NormalPlay: Tip-off formation (Home possession)
    NormalPlay --> NormalPlay: PASS ok (1.5s) / MOVE ok (2.0s) / FOUL / OREB (14s clock)
    NormalPlay --> Turnover: Intercept / Strip / 24s Violation
    Turnover --> NormalPlay: flip_possession() (24s clock)
    NormalPlay --> ShotMissed: SHOOT missed (1.2s)
    ShotMissed --> NormalPlay: Rebound (OREB=14s / DREB=flip 24s)
    NormalPlay --> PendingKickoff: SHOOT made (+2/+3, credit assist)
    PendingKickoff --> AwaitingInbound: Kickoff reset (1.0s, baseline formation)
    AwaitingInbound --> NormalPlay: Inbound pass (1.5s, safety boost ≤5% TO)
```

### 4.4 Off-Ball Coordinated Movement ([movement.py](backend/src/app/engine/movement.py))
After every normal/inbound transition, `reposition_players()` moves all 9 non-handler players without collisions:
- **Offense Spacing**: Assigns position-based vertical lanes (`PG=3, SG=6, SF=0, PF=4, C=2`) shifted relative to the ball handler's lane, and pushes bigs (`PF/C`) deep toward the basket, wings (`SG/SF`) to the flanks, and guards to the perimeter.
- **Defense Pairing & Rim Protection**: Pairs defenders 1-to-1 with attackers sorted by `position5`, positioning each defender 1 cell between their man and the defended rim. Once the ball handler crosses half-court, the defending `C` (and `PF` if far) drops to protect the rim (`(13, 3)` or `(1, 3)`).
- **Collision-Free Stepping**: Iterates players in random order, takes a greedy 8-neighbor step toward the target cell, and falls back to **BFS shortest path** around occupied cells if locally blocked.

### 4.5 Exact Resolution Formulas ([heuristics.py](backend/src/app/engine/heuristics.py))

1. **Action Decision (`decide_handler_action`)**:
   - `shot_clock <= 2.0s` → always `SHOOT`.
   - `dist_ft > 31.0` → `65% MOVE`, `35% PASS`, `0% SHOOT`.
   - Base shoot probability: Paint (`<=14 ft`) = `58%`; Midrange (`14–23.75 ft`) = `40%`; 3PT (`23.75–31 ft`) = `clamp((three_pt_pct - 0.15) * 1.15, 0.14, 0.38)`.
   - Shot-clock urgency (`<= 7.0s`): smoothly ramps shoot probability up toward `90%` (capped at `92%`).
   - Remaining probability splits `75% PASS / 25% MOVE` in the paint, `50/50` elsewhere.

2. **Pass Interception (`resolve_pass_outcome`)**:
   - Projects every defender onto the directed pass segment (`point_to_segment_projection` → `(dist, t)`).
   - **No defenders within `0.72` cells of the pass lane → 100% pass completion!**
   - Otherwise, turnover probability scales with `passer.turnover_rate`, defender `steal_rate / (0.5 + dist)`, and pass length (`> 2.5` cells). Any defender standing directly in the lane (`dist <= 0.45`) spikes interception risk up to `75%`. Inbound passes receive a `safety_boost = 0.5` capping turnover risk at `<= 5%`.

3. **Dribble & On-Ball Steals (`resolve_move_outcome`)**:
   - Legal moves are unoccupied 8-neighbor steps strictly closer to the target rim.
   - Only defenders within `1.05` cells (`nearby`) can strip or foul! If none are adjacent, the dribble always succeeds.
   - Active move strip chance: `clamp(handler.turnover_rate * 0.35 + sum(nearby.steal_rate) * 1.5, 0.02, 0.22)`.
   - Holding (`IDLE`) near defenders can draw a `FOUL_DRAWN` (`8%`) or get stripped (`<= 14%`).

4. **Shot Make Probability (`shot_make_probability`)**:
   - Base = `three_pt_pct` if `dist_ft >= 23.75` else `two_pt_pct`.
   - **Paint bonus**: `<= 10 ft` adds `+0.04` (cap `0.78`).
   - **Quadratic range decay**: beyond the 3-point arc (`dist_ft > 23.75 ft`), multiplies by `max(0.08, 1.0 - ((dist_ft - 23.75) / 22.0) ** 2)` (floor `0.04`), penalizing deep heaves in both shot resolution and `LegendsPolicy` EV evaluation.
   - **Backcourt shot gating (`can_shoot_from_position`)**: `LegendsPolicy` and the PPO `action_mask` disallow backcourt shots (before midcourt) unless `shot_clock <= 2.0s`, `game_clock <= 10.0s`, or `is_clutch_time`.
   - **Fatigue penalty**: if `current_stamina < 0.40`, subtracts `(0.40 - current_stamina) * 0.25` (floor `0.15`, or `0.03` beyond `30 ft`).
   - **Clutch modifier (`is_clutch_time`)**: in `quarter >= 4` and final 5 minutes (`game_clock_remaining <= 300.0s`), adds `(clutch_factor - 0.5) * 0.12` (clamped `[0.10, 0.95]`).
   - *(Note: defender proximity and `block_rate` are NOT factored into shot probability yet.)*

5. **Rebounds (`resolve_rebound`)**:
   - Eligible pool = players within `4.25` cells of the target rim (fallback: closest players within `+1.0` cell).
   - Weight per player:
     $$w_i = (0.04 + \text{rebound\_rate}_i) \times \underbrace{(2.4\text{ if def else }1.0)}_{\text{defensive advantage}} \times \frac{1}{0.5 + d_i^{2.2}}$$
   - Offensive rebound resets shot clock to `14s`; defensive rebound flips possession (`24s`).

6. **Determinism**: Each `MatchRunner` owns an isolated `random.Random(seed)` (generated per simulation and saved in `match_simulations.random_seed`). Re-running with the same seed and policy yields bit-for-bit identical results.

---

## 5. Subsystem 3: AI Policies & Reinforcement Learning ("Legends" Mode)

**Location:** [policies.py](backend/src/app/engine/policies.py), [rl_features.py](backend/src/app/engine/rl_features.py), [rl_environment.py](backend/src/app/engine/rl_environment.py), [rl_policy.py](backend/src/app/engine/rl_policy.py), [train_legends_rl.py](backend/scripts/train_legends_rl.py)

"Legends" is **not** a separate NBA team — it is an **AI offensive policy** toggleable per match side (`home` and/or `away`) on the Bracket Tree!

### Three Offensive Policies (Strategy Pattern)
| Policy Class | Version Tag | How It Decides |
|---|---|---|
| `HeuristicPolicy` | `heuristic-v1` | Stochastic rule-based basketball heuristics (`heuristics.py`). Default for normal teams. |
| `LegendsPolicy` | `legends-ev-v1` | **1-step Analytical Expected Value (EV)**: computes range-aware `E[pts]` for `SHOOT` (when `can_shoot_from_position` holds), best `PASS` (`E[pts_mate] * (1 - P_TO)`), and best legal `MOVE` (`E[pts_moved] * (1 - P_strip)`), and picks the argmax. Selected via `legends_ev` in the Bracket Tree (or fallback if RL model ZIP is absent). |
| `TrainedLegendsPolicy` | `legends-ppo-v1` | Offline-trained **`sb3_contrib.MaskablePPO`** neural policy loaded by default from `backend/models/legends-ppo.zip` (overrideable via `LEGENDS_MODEL_PATH`, cached via `@lru_cache`, deterministic inference). Selected per side via `legends_rl`; mixing EV and RL across sides records `legends-mixed-v1`. |

### RL Formulation (`LegendsPossessionEnv` — Gymnasium)
- **Observation Space (`Box(66,)`, float32)**: Canonicalized so the attacking hoop is **always** at `x_norm = 1.0` (works identically whether playing Home or Away!):
  - **6 Game Context features**: normalized shot clock, game clock, quarter, own score, opp score, score diff.
  - **7 Ball Handler features**: `x_norm, y_norm, two_pt_pct, three_pt_pct, turnover_rate, current_stamina, usage_rate`.
  - **28 Teammate features** (`4 × 7`): same 7 features for each of the 4 teammates.
  - **25 Defender features** (`5 × 5`): `x_norm, y_norm, steal_rate, block_rate, foul_rate` for each of the 5 defenders.
  - Total = `6 + 7 + 28 + 25 = 66` floats.
- **Action Space (`Discrete(13)`) with Action Masking**:
  - `0`: `SHOOT` — masked by `can_shoot_from_position` (always legal in frontcourt; in backcourt only under desperation `<=2s`, final `10s`, or clutch time)
  - `1..4`: `PASS` to teammates `0..3`
  - `5..12`: `MOVE` in 8 compass directions (`N, NE, E, SE, S, SW, W, NW`) — masked `True` **only** if unoccupied and strictly closer to the target rim.
  - **Why MaskablePPO?** Standard PPO wastes exploration trying illegal moves (out-of-bounds, occupied cells, stepping backward, unforced backcourt heaves). MaskablePPO zeroes out illegal logits before sampling!
- **Reward Function (Zero Artificial Shaping)**:
  $$r_t = (\text{own\_score}_{t+1} - \text{opp\_score}_{t+1}) - (\text{own\_score}_t - \text{opp\_score}_t)$$
  When the controlled team loses possession (or enters `pending_kickoff` / `awaiting_inbound` resets), the environment automatically advances baseline transitions until the controlled team has a live offensive decision again, so turnovers/misses naturally incur `-2`/`-3` downstream penalty when the opponent scores.
- **Training**: `make train-rl` (`200,000` timesteps, `MlpPolicy`, `n_steps=512`, `batch_size=64`, LAL vs BOS, saved to `backend/models/legends-ppo.zip` + `legends-ppo.json`).

### Benchmark Results (`backend/models/legends-ppo.json` & `reports/main.tex` Table 3)
Evaluated across **30 held-out seeds (`100000..100029`)**, **400 transitions/match**, **Lakers (Home)** controlled by the evaluated policy vs **Celtics (Away)** using default heuristics:

| Policy | Version | Mean Score Margin (`LAL - BOS`) | Lakers Win Rate |
|---|---|---:|---:|
| **Heuristic (Baseline)** | `heuristic-v1` | **`-0.17`** | `14 / 30` (`46.7%`) |
| **Legends EV (Analytical)** | `legends-ev-v1` | **`+5.57`** | `20 / 30` (`66.7%`) |
| **Legends PPO (Trained RL)** | `legends-ppo-v1` | **`+13.63`** | **`29 / 30` (`96.7%`)** |

**Key takeaway for your presentation**: Once range-aware quadratic 3PT decay, backcourt shot gating (`can_shoot_from_position`), and kickoff/inbound-aware RL episodes were aligned across the engine, **a clean performance hierarchy emerged**: Heuristic plays roughly even (`-0.17`), 1-step analytical Legends EV gains `+5.57` (`66.7%` wins), and **Legends MaskablePPO reaches `+13.63` (`96.7%` wins)** by learning multi-step offensive positioning and passing sequences beyond 1-step greedy EV!

---

## 6. Subsystem 4: Backend API, Domain Layer & PostgreSQL Schema

**Location:** [backend/src/app/](backend/src/app) | **Migrations:** [backend/alembic/versions/](backend/alembic/versions) (9 migrations, 1 merge head)

### 6.1 PostgreSQL Entity-Relationship Diagram (8 Tables)

```mermaid
erDiagram
    teams ||--o{ players : "has roster"
    sessions ||--o{ users : "has participants"
    users ||--o| sessions : "owner_id"
    teams ||--o{ users : "claimed team (unique per session)"
    sessions ||--o{ matches : "has 7 bracket matches"
    teams ||--o{ matches : "home / away / winner"
    matches ||--o| matches : "next_match_id (bracket tree)"
    matches ||--o| match_simulations : "1:0..1 simulation"
    match_simulations ||--o{ match_events : "ordered semantic events"
    match_simulations ||--o{ match_frame_chunks : "persisted frame snapshots"

    teams {
        uuid id PK
        string catalog_id UK
        string name
        string abbreviation
        int nba_team_id
        string season
        json team_stats
    }
    players {
        uuid id PK
        uuid team_id FK
        string catalog_id UK
        string name
        int nba_player_id
        string position
        string position5
        bool is_starter
        json attributes
    }
    sessions {
        uuid id PK
        string hash UK
        string name
        uuid owner_id FK
    }
    users {
        uuid id PK
        uuid session_id FK
        uuid team_id FK
        int join_sequence
        string name
    }
    matches {
        uuid id PK
        uuid session_id FK
        int round
        int slot_in_round
        uuid home_team_id FK
        uuid away_team_id FK
        uuid next_match_id FK
        string next_match_slot
        string status
        int home_score
        int away_score
        uuid winner_team_id FK
    }
    match_simulations {
        uuid id PK
        uuid match_id UK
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
    }
    match_events {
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
    match_frame_chunks {
        uuid id PK
        uuid simulation_id FK
        int chunk_index
        int first_iteration
        int frame_count
        json frames
    }
```

**Critical Integrity & Concurrency Safeguards:**
- `uq_users_session_join_sequence (session_id, join_sequence)` + `SELECT ... FOR UPDATE` on `sessions` prevents duplicate join ordering.
- `uq_users_session_team (session_id, team_id)` + `FOR UPDATE` prevents two participants from claiming the same NBA team simultaneously (`409 team_unavailable`).
- `uq_match_simulations_match_id (match_id)` + `FOR UPDATE` on `matches` prevents duplicate simulation runs if two viewers click Simulate at the exact same instant (`409 match_already_simulated`).

### 6.2 Complete REST API Map (15 Endpoints)

| Area | Method & Route | Purpose |
|---|---|---|
| **Health** | `GET /health` | Verifies API & DB connectivity (`SELECT 1`). |
| **Sessions** | `POST /sessions` | Creates session (`#RC-XXXX-SFX`), owner user (`join_sequence=1`), **and** auto-generates the 8-team bracket in one transaction (`SessionSetupService`). |
| | `GET /sessions/{session_hash}` | Looks up session descriptor (case/hash-prefix insensitive). |
| | `POST /sessions/{session_hash}/join` | Adds participant with next `join_sequence`. |
| | `GET /sessions/{session_hash}/participants` | Lists all participants ordered by `join_sequence` with `is_owner`. |
| | `DELETE /sessions/{session_hash}/participants/{user_id}` | Non-owner leaves session (automatically frees their claimed team). |
| | `DELETE /sessions/{session_hash}?user_id=...` | Owner deletes entire session (cascading manual cleanup in FK-safe order). |
| **Team Locker** | `GET /team/{session_hash}/team-locker?user_id=...` | Returns the 8 Round-0 bracket teams with rosters, stats, and status (`available`, `locked_by_you`, `locked_by_other` — also marks eliminated teams unavailable). |
| | `POST /team/{session_hash}/team-locker/claim` | Locks a team for a participant (irreversible unless leaving session). |
| **Bracket** | `GET /bracket/{session_hash}?user_id=...` | Returns the 3 rounds (`QF`, `SF`, `Final`) + `generated` & `can_generate` flags. |
| | `POST /bracket/{session_hash}` | Owner-only bracket generation (randomly samples 8 teams; inserts rounds in reverse order `2 → 1 → 0` so `next_match_id` FKs are always valid). |
| **Matches** | `POST /matches/{match_id}/simulation` | Runs match simulation (`{sessionHash, iterations, legendsSides}`), persists events + frames, advances winner to `next_match_id`, returns `201` with full payload. |
| | `GET /matches/{match_id}/simulation?session_hash=...` | Loads persisted simulation (`frames`, `events`, `teams`, `players`, `summary`) for replay or stats. |
| **Commentary** | `POST /commentary/batch` | Generates (or loads cached) LLM play-by-play lines for up to 250 snapshots in `en-US` or `pt-BR`. |
| | `POST /commentary/tts` | Synthesizes text to raw MP3 (`audio/mpeg`) via Edge Neural TTS (`Cache-Control: 86400s`). |

### 6.3 Match Simulation Transaction Flow (How CPU Work Stays Non-Blocking)

```mermaid
sequenceDiagram
    participant FE as Frontend
    participant API as MatchesRouter
    participant Svc as MatchService
    participant Repo as MatchRepository
    participant Adp as MatchEngineAdapter
    participant Eng as MatchRunner (Thread)
    participant DB as PostgreSQL

    FE->>API: POST /matches/{id}/simulation
    API->>Svc: simulate_match(session_hash, match_id, iterations, legends_sides)
    Svc->>Repo: get_match_context()
    Repo->>DB: Validate session, ready status, rosters
    Svc->>Repo: reserve_simulation()
    Repo->>DB: SELECT match FOR UPDATE + INSERT match_simulations(status="running") + COMMIT
    Note over Svc,DB: DB transaction closed before CPU work starts!
    Svc->>Adp: asyncio.to_thread(adapter.run, ...)
    Adp->>Eng: Convert UUIDs->slugs, run_simulation(1000) + sudden-death OT
    Eng-->>Adp: EngineSimulationResult (grid frames + events)
    Adp-->>Svc: Convert slugs->UUIDs, grid(15x7)->court(94x50 ft)
    Svc->>Repo: complete_simulation()
    Repo->>DB: Single TX: update simulation("completed"), bulk insert events & frame_chunk(0), finish match, advance winner to next_match_id (+ set "ready" if both slots filled)
    Repo-->>FE: 201 Created (full MatchSimulationResponse)
```

- **Failure Resilience**: If the engine throws, `fail_simulation()` rolls back and marks `match_simulations.status = "failed"`, leaving the `Match` and bracket untouched (`500 simulation_failed`).
- **Storage Detail**: Although the table is named `match_frame_chunks`, `complete_simulation()` currently stores all frames (~1001 frames) in a single chunk (`chunk_index = 0`) and returns the full simulation payload in one response (no pagination/streaming yet).

---

## 7. Subsystem 5: AI Commentary & Neural Voice Narration

**Backend:** [commentary/service.py](backend/src/app/domain/commentary/service.py), [commentary/tts_service.py](backend/src/app/domain/commentary/tts_service.py)
**Frontend:** [factExtractor.ts](frontend/src/pages/MatchBroadcast/factExtractor.ts), [commentaryFrameSampling.ts](frontend/src/pages/MatchBroadcast/commentaryFrameSampling.ts), [commentaryVoiceController.ts](frontend/src/services/commentaryVoiceController.ts), [commentaryAudioPlayer.ts](frontend/src/services/commentaryAudioPlayer.ts)

Rather than firing expensive LLM calls frame-by-frame during playback, the app uses a **pre-playback batch pipeline + smart client-side fact extraction + multi-layer caching**:

1. **Frame Sampling (`commentaryFrameSampling.ts`)**: Picks up to **12 evenly distributed significant frames** across the match (`shot_made`, `foul`, `turnover`, `steal`, `pass_intercepted`, etc.).
2. **Client-Side Basketball Fact Extraction (`factExtractor.ts`)**: Instead of sending raw frame dumps to the LLM, `FactExtractor` runs **10 prioritized narrative detectors** with cooldowns and one-shot deduplication:
   - `endgame`, `milestone` (player 10/15/20/25/30 pts; team 50/75/100 pts), `lead` (≥3 lead changes or ≥2 ties in 15 frames), `run` (≥6 unanswered pts), `close` (≤5 pt margin after halftime), `hot` (≥3 of last 4 shots), `top` (scoring leader ≥15 pts & +5 ahead), `foulTrouble`, `cold` (≥12 scoreless frames), `blowout` (≥20 pt margin).
   - Emits up to 6 concise ASCII facts (`fx`) + human-readable basketball phase/clock strings (`first quarter`..`crunch time`, `about 4 minutes left`) so the LLM never leaks technical words like "frame 420".
3. **LLM Generation & Caching (`CommentaryService`)**:
   - Checks **frontend `localStorage` LRU cache** (12 entries) → then **PostgreSQL cache** (`match_simulations.commentaries[locale]`).
   - On cache miss, calls the free, unauthenticated **Pollinations OpenAI-compatible API** (`https://text.pollinations.ai/openai`, model `"openai"`) in batches of `10` snapshots, carrying a sliding window of the last `3` lines (`recent_commentary`) to forbid repetitive phrasing.
   - Strict prompt rules enforce TTS-friendly spoken prose (1 punchy sentence ≤ 20 words, no markdown/emojis/abbreviations like `3pt`/`Q4`/`~`/`pts`), followed by regex normalization.
   - **Graceful Degradation**: If Pollinations fails or times out (`20s`), the backend still returns `200` with `c: null` and the frontend seamlessly interleaves up to **12 localized contextual fallback lines** (`CloseGame`/`Endgame`/`Generic` in `en-US` and `pt-BR`), plus live silence-gap fillers.
4. **Neural Voice Synthesis & Audio Queue (`CommentaryTtsService` + `CommentaryVoiceController`)**:
   - Uses free **Microsoft Edge Neural TTS** (`edge-tts`): `en-US-GuyNeural` (English) / `pt-BR-AntonioNeural` (Portuguese) at `rate="+10%"`, `pitch="+2Hz"`.
   - Sanitizes text (`102-98` → `102 to 98` / `102 a 98`, expands `Q1–Q4`, truncates at 260 chars), caches MP3 bytes in a **256-entry server LRU** and **120-entry client LRU**.
   - **Prefetching & Freshness**: As line `N` plays, `CommentaryVoiceController` **prefetches line `N+1`** in the background; if a new commentary frame arrives while an older request is still fetching, it aborts the stale request; `CommentaryAudioPlayer` caps its queue at `MAX_QUEUED = 2` (active + freshest pending) so audio never lags behind the court.
   - **Browser Fallback**: If `/commentary/tts` fails (`502`), it automatically falls back to the browser's `window.speechSynthesis` API!

---

## 8. Subsystem 6: Frontend, 2D Court Broadcast & Post-Match Analytics

**Location:** [frontend/src/](frontend/src)

### 8.1 Tech Stack & Conventions
- **React 19 + TypeScript + Vite 8 + React Router 7**
- **State**: **Zustand** (`sessionStore`, `teamStore`, `bracketStore` — persisting session memberships and per-match Legends toggles to `localStorage`) + **TanStack Query** (REST queries, startup session reconciliation against PostgreSQL).
- **Styling & UX**: CSS Modules + CSS custom properties in [tokens.css](frontend/src/styles/tokens.css) with **Dark (default)** and **Light** themes, **Framer Motion** animations, and a lightweight custom **i18n** provider (`en-US` & `pt-BR`, auto-detected from `navigator.language`).
- **Route Guard**: `AppLayout` redirects users with an active session to `/team-locker` if they try to open `/bracket-tree` or `/matches/*` before claiming a team.

### 8.2 The 5 Pages & Standout Features
1. **Home (`/`)**: Create/Join tournament modals (auto-normalizing codes/URLs like `#RC-1234-BKN`), live participant list for the active session, and up to 5 recent tournaments.
2. **Team Locker (`/team-locker`)**: Available vs. Claimed clubs, team ratings (`Pace`, `Off Rtg`, `Def Rtg`), roster table with expandable **`PlayerStatNet`** — a **12-axis SVG radar chart** plotting each player's **league-wide percentiles** computed lazily from `data/processed/players.json`.
3. **Bracket Tree (`/bracket-tree`)**: 3-round visual tree (`QF → SF → Final`), **per-side Legends AI toggles** on ready matches, **Quick Simulate** (`iterations: 1000`), and automatic **Tournament Celebration** (`VictoryOverlay` showing Champion / Runner-Up / Eliminated + top 4 trophies when your team finishes its run).
4. **Match Broadcast (`/matches/:matchId`)**:
   - **Court Rendering (`CourtStage`)**: Scales NBA feet (`94 × 50 ft`) × `10` into a `940 × 500` SVG hardwood court with NBA CDN player headshots, live color-coded stamina bars (red pulsing `< 40%`, matching the engine's fatigue penalty threshold!), and animated basket nets.
   - **Ball Arc Physics ([ballFlight.ts](frontend/src/pages/MatchBroadcast/hooks/ballFlight.ts))**: Computes 9-sample parabolic `z(t)` arcs for shots (`6–12 ft` peak) and missed-shot rebound caroms (rim → rebounder with `220 ms` catch dwell before follow-up pass/dribble), lifting and scaling the ball while shrinking its floor shadow for 3D depth. Also choreographs defender steal lunge-and-recoil keyframes!
   - **Spoiler-Free Rim Timing**: Delays scoreboard score increments, `+2`/`+3` badges, `shot_made`/`shot_missed`/`rebound` play-by-play entries, SVG shockwave VFX, and final `VictoryOverlay` until the ball visually impacts the rim.
   - **100% Procedural Web Audio SFX ([gameSoundEffects.ts](frontend/src/services/gameSoundEffects.ts))**: Zero `.mp3`/`.wav` files! Synthesizes a seamless pink-noise arena crowd loop with breathing LFOs, random sneaker squeaks, hardwood dribbles, net swishes, metallic dual-oscillator rim clanks, FM-trilled referee whistles, and a 3-oscillator sawtooth game buzzer — all scheduled to exact impact delays!
   - **Playback Persistence**: Saves `{ frameIndex, iteration, isComplete, hasWatched, hasSkippedFrames }` in `localStorage` so viewers can resume where they left off, scrub with the timeline slider, change speed (`1× / 1.5× / 2×`), or enter Fullscreen.
5. **Match Stats (`/matches/:matchId/stats`)**: Computed **100% client-side** from the persisted simulation:
   - **6 Match Trophies**: MVP (`PTS + 1.2·REB + 1.5·AST + 2·STL + 0.1·PASS - 1.5·TO - 0.4·FG_MISSED`), Top Scorer, Sharpshooter, Playmaker, Glass Cleaner, Defensive Anchor.
   - **Interactive SVG Charts**: Score progression (with hover frame inspector), lead margin & unanswered scoring runs (`≥ 6 pts`), intra-team passing network (top 16 links with player headshots), sortable player box score, and **15 × 7 Gaussian-blurred player court heatmap + shot chart**.

---

## 9. Testing Coverage

- **Backend (`backend/tests/` — `pytest` + `pytest-asyncio` + `httpx`)**: 24 test modules covering config, DB models & seeding, repositories & services (sessions, setup, team locker, bracket, matches, engine adapter, commentary, TTS), API routers & response schema invariants, and engine physics/kickoff/match runner/RL features/spatial realism!
- **Frontend (`frontend/tests/` — `node:test`)**: 7 test suites covering `ballFlight`, `commentaryAudioPlayer`, `commentaryScheduling`, `commentaryTtsClient`, `commentaryVoiceController`, `factExtractor`, and `tournamentCelebration`. *(Note: `commentaryTtsClient.test.mjs` still expects an older JSON audio format from before `/commentary/tts` switched to raw MP3 bytes.)*

---

## 10. Honest Limitations & Likely Professor Q&A Prep

Being transparent about trade-offs and knowing the exact code behind them will impress professors in a university defense:

### Q1: *"How does your PPO Reinforcement Learning agent compare against the analytical Expected-Value (EV) Legends baseline?"*
- **Answer**: In our 30-game held-out LAL vs. BOS benchmark (`backend/models/legends-ppo.json`, 400 transitions/game), the baseline heuristic averages `-0.17` (`46.7%` wins), 1-step analytical Legends EV improves to `+5.57` (`66.7%` wins), and **Legends MaskablePPO reaches `+13.63` (`96.7%` wins)**. Why? Because EV only looks 1 step ahead (and uses average-steal turnover estimates), whereas PPO optimizes cumulative score differential across multi-step sequences—learning how to advance past defenders, find higher-value shooting lanes after quadratic range decay, and pass into open positions while respecting the legal-action mask! Still, we candidly note this is a single-matchup simulator benchmark (30 seeds), not real-NBA validation.

### Q2: *"Why pre-simulate the whole match and store all frames in PostgreSQL instead of streaming live over WebSockets or SSE?"*
- **Answer**: Pre-simulating deterministically once and persisting `(match_events, match_frame_chunks)` gives us **reproducibility** (via `random_seed`), **instant bracket advancement**, **free scrubbing/replaying/speed controls (`1×/1.5×/2×`)**, **multi-viewer consistency** (every user in the session sees the exact same game), and **post-match analytics** (heatmaps, passing networks, trophies) from one single source of truth — at a fraction of the infrastructure complexity. The table `match_frame_chunks` is already designed to support future chunked/SSE streaming if match lengths grow.

### Q3: *"How do you prevent race conditions in a multiplayer session without external auth?"*
- **Answer**: Three database-level guarantees in PostgreSQL:
  1. `SELECT ... FOR UPDATE` row locks + `uq_users_session_join_sequence` when joining a session.
  2. `FOR UPDATE` + `uq_users_session_team (session_id, team_id)` when claiming a team in the Team Locker (returns `409 team_unavailable` on conflict).
  3. `FOR UPDATE` + `uq_match_simulations_match_id (match_id)` to reserve a `status="running"` row **before** offloading CPU simulation to `asyncio.to_thread`, so concurrent simulation requests fail fast with `409 match_already_simulated` instead of double-running.

### Q4: *"Are all 12 ingested NBA player attributes and team stats actually used in the simulation?"*
- **Answer**: Be candid!
  - **9 of 12** player attributes drive the engine directly (`two_pt_pct`, `three_pt_pct`, `turnover_rate`, `foul_rate`, `rebound_rate`, `steal_rate`, `stamina`, `clutch_factor`, `usage_rate`).
  - `block_rate` is included in the 66-dim RL observation vector and UI radar chart, though blocks aren't yet resolved in `heuristics.py`.
  - `ft_pct` and `assist_rate` are ingested, stored, and shown on the Team Locker radar chart, ready for future free throws and pass-quality bonuses (assists are currently credited to `last_passer_id`).
  - Similarly, `MatchEngineAdapter._team_to_engine()` currently passes placeholder `TeamStats(pace=1.0, off_rtg=100.0, def_rtg=100.0)` instead of DB `team_stats` — an acknowledged simplification in `reports/main.tex §8`.

### Q5: *"How does the app stay resilient if external AI services (Pollinations LLM or Edge TTS) go down during a live demo?"*
- **Answer**: Multi-layered fallbacks at every step:
  1. **Commentary**: Checked in browser `localStorage` cache → PostgreSQL `match_simulations.commentaries` cache → Pollinations API. If Pollinations fails/times out, the API still returns `200` and the frontend seamlessly plays localized contextual fallback lines (`en-US`/`pt-BR`).
  2. **Voice TTS**: Checked in client LRU (120 clips) → server LRU (256 clips) → Edge Neural TTS. If Edge TTS fails (`502`), `CommentaryVoiceController` automatically falls back to the browser's native `window.speechSynthesis`.
  3. **NBA Images**: `NbaImage` falls back to player initials / team abbreviations if `cdn.nba.com` is unreachable.

### Q6: *"Why is there a `15 × 7` discrete grid in the engine but `94 × 50 ft` on the frontend?"*
- **Answer**: Keeping the simulation state space discrete (`105` cells) makes collision-free BFS pathfinding, spatial thresholds, and RL state/action spaces fast and tractable. `MatchEngineAdapter` maps grid coordinates linearly to standard NBA court dimensions (`94 × 50 ft`), and the frontend scales `1 ft = 10 SVG units` (`940 × 500`) with smooth Framer Motion interpolation and parabolic 3D ball arcs so the visual broadcast feels fluid and realistic.

---

## 11. Quick Live Demo Runbook

```bash
# 1. First-time setup (creates backend/.env, installs Python deps via uv, starts Postgres 16, runs Alembic migrations)
make bootstrap

# 2. Seed the 8 NBA teams & 149 players from data/processed/ (idempotent)
cd backend && uv run python -m app.db.seed && cd ..

# 3. Install frontend dependencies (first time only)
cd frontend && npm install && cd ..

# 4. Launch Backend (:8000) + Frontend (:5173) together
make dev
```

- **Frontend UI**: `http://localhost:5173`
- **Swagger / OpenAPI Docs**: `http://localhost:8000/docs`
- **Legends RL (PPO) Activation**: `backend/models/legends-ppo.zip` is loaded by default when a side is toggled to `Legends RL` in the Bracket Tree (install optional deps with `uv sync --extra rl`, or override path via `LEGENDS_MODEL_PATH`). If the `.zip` is missing, `legends_rl` gracefully falls back to `Legends EV` (`legends-ev-v1`). Retrain anytime via `make train-rl`.
- **Standalone Engine Demo (no DB needed)**: `uv run python -m app.engine.demo`
- **Rebuild Academic PDF Report**: `make report` (compiles [reports/main.tex](reports/main.tex) → `reports/main.pdf`).
