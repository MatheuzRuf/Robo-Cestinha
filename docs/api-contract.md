# Match Simulation & Commentary API Contract

For the full OpenAPI 3.0.3 schema covering all routers (`/health`, `/sessions`,
`/team`, `/bracket`, `/matches`, `/commentary`), see
[`backend/openapi.yaml`](../backend/openapi.yaml).

## 1. Run a match simulation

`POST /matches/{match_id}/simulation` (`201 Created`)

Runs a deterministic simulation for a `ready` match, persists the simulation,
events, and frame chunks to PostgreSQL, updates the match score/winner, and
advances the winner into the next bracket slot.

Request body:

```json
{
  "sessionHash": "RC-1234",
  "iterations": 1000,
  "legendsPolicies": {
    "home": "legends_ev",
    "away": "legends_rl"
  }
}
```

- `iterations` (`>= 1`, bounded by `MAX_SIMULATION_ITERATIONS`, default `1000`):
  number of normal-play transitions. If tied at the limit, sudden-death overtime
  transitions continue until one team scores (`terminationReason: "overtime_score"`).
- `legendsPolicies` (optional): maps `"home"` and/or `"away"` to `"legends_ev"`
  (expected-value policy) or `"legends_rl"` (trained `MaskablePPO` policy).
  Omitted sides use `HeuristicPolicy`. If the RL model `.zip` is missing,
  `"legends_rl"` falls back to `"legends_ev"`.
- `legendsSides` (optional, legacy): list of `"home"` / `"away"` sides; mapped
  to `"legends_ev"` when `legendsPolicies` is not provided.

Error responses:

- `404 match_or_session_not_found` — session or match does not exist.
- `409 match_not_ready` — one or both team slots are unfilled.
- `409 match_already_simulated` — match already has a simulation record.
- `422 invalid_iterations` — exceeds `MAX_SIMULATION_ITERATIONS` or invalid.
- `500 simulation_failed` — engine failure (simulation marked `failed`, bracket
  not advanced).

## 2. Retrieve a persisted simulation

`GET /matches/{match_id}/simulation?session_hash={session_hash}` (`200 OK`)

Returns the exact same response payload from PostgreSQL for replay or
post-match statistics. Returns `404 simulation_not_found` if no completed
simulation exists for that match/session.

## 3. Simulation response shape

Top-level keys: `match`, `simulation`, `teams`, `players`, `frames`, `events`,
`summary`.

- `match`: `matchId`, `sessionHash`, `status` (`"finished"`).
- `simulation`: `status` (`"completed"`), `iterationsLimit`,
  `iterationsCompleted`, `overtimeIterations`, `terminationReason`
  (`"iteration_limit"` | `"overtime_score"`), `legendsSides`, `policyVersion`
  (`"heuristic-v1"` | `"legends-ev-v1"` | `"legends-ppo-v1"` |
  `"legends-mixed-v1"`).
- `teams`: `home` and `away` objects (`teamId`, `nbaTeamId`, `name`,
  `abbreviation`).
- `players`: roster metadata (`playerId`, `nbaPlayerId`, `teamId`, `side`,
  `name`, `position`, `number`).
- `frames`: `iterationsCompleted + 1` contiguous snapshots (`iteration: 0..N`),
  each with `playerWithBallId`, 10 on-court `players` (`playerId`, `x` in
  `0..94`, `y` in `0..50`, `stamina` in `0..1`), `ball` (`x`, `y`, `height`,
  optional `trajectory` with `type` `"pass"` | `"shot"` | `"inbound"` and
  optional `intendedToPosition`/`intendedToPlayerId` on interceptions),
  `score` (`home`, `away`), `possessionTeamId`, and optional `phase`
  (`"play"` | `"kickoff"`).
- `events`: ordered semantic log (`sequence`, `iteration`, `type`, `teamId`,
  `playerId`, `targetPlayerId`, `data`), covering `game_started`, `kickoff`,
  `inbound_pass`, `pass_completed`, `pass_intercepted`, `shot_attempted`,
  `shot_made` (with `pointsScored`, `scoreAfter`, and optional `targetPlayerId`
  for assist), `shot_missed`, `rebound` (`reboundType`: `"offensive"` |
  `"defensive"`), `foul`, `turnover`, `possession_changed`, `overtime_started`,
  and `game_finished`.
- `summary`: `homeScore`, `awayScore`, `winnerTeamId`.

## 4. Commentary & neural TTS endpoints

- `POST /commentary/batch` — accepts up to 250 frame-indexed snapshots (`f`,
  `tf`, `ev`, `st`, `fx`), `locale` (`"en-US"` | `"pt-BR"`), `recent_commentary`,
  and optional `match_id`. Checks PostgreSQL cache (`match_simulations.commentaries`)
  first, generates missing lines in batches via Pollinations Text API, caches
  them, and returns `{ "commentaries": [{ "f": 10, "c": "..." }] }`.
- `POST /commentary/tts` — accepts `{ "text": "...", "locale": "en-US" | "pt-BR" }`
  (max 300 chars) and returns `audio/mpeg` bytes synthesized via `edge-tts`
  (cached server-side with `Cache-Control: public, max-age=86400`; `502` on
  upstream synthesis failure, allowing frontend fallback to `speechSynthesis`).
