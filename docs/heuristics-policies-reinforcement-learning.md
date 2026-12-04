# Heuristics, Policies, and Reinforcement Learning in the Basket Robot

This document explains the decision-making part of the simulation engine:

1. how the game decides an action;
2. how heuristics convert attributes into probabilities;
3. how a `Policy` separates selection from resolution;
4. how `LegendsPolicy` compares expected values;
5. how the Gymnasium environment represents a possession;
6. how `MaskablePPO` learns an offensive policy;
7. how the trained model is loaded into a match;
8. how to explain the topic in a presentation.

Central point:

> A `Policy` decides **which action to execute**. The heuristics and state machine resolve **what happens afterward**.

---

## 1. Decision hierarchy

```mermaid
flowchart TD
    Estado[Current match state]
    Handler[Select ball handler]
    Policy[Policy selects an action]
    Acao[SHOOT, PASS, or MOVE]
    Heuristicas[Heuristics resolve the outcome]
    Atualiza[Update clock, score, and possession]
    Log[Record event]

    Estado --> Handler --> Policy --> Acao
    Acao --> Heuristicas --> Atualiza --> Log
```

Central files:

```text
backend/src/app/engine/
├── heuristics.py
├── policies.py
├── rl_features.py
├── rl_environment.py
├── rl_policy.py
├── state_machine.py
└── match_runner.py

backend/scripts/train_legends_rl.py
```

Implemented policies:

| Policy | Behavior |
|---|---|
| `HeuristicPolicy` | preserves the original probabilistic baseline |
| `LegendsPolicy` | compares the expected value of shooting, passing, and moving |
| `TrainedLegendsPolicy` | uses a trained MaskablePPO model |

---

## 2. State Used by the Decision

Before choosing an action, the agent receives `GameState`.

The relevant data include:

- score;
- point differential;
- quarter clock;
- shot clock;
- offensive team;
- defensive team;
- player with the ball;
- player positions;
- player attributes;
- stamina;
- possessions related to the current state.

The integration point is:

```python
decision = policy.decide(state, rng)
```

All policies produce the same type of result:

```python
ActionDecision(
    action_type="PASS",
    target_player=receiver,
)
```

| Field | Meaning |
|---|---|
| `action_type` | `SHOOT`, `PASS`, or `MOVE` |
| `target_player` | pass target player |
| `direction` | movement direction |

---

## 3. Policy Contract

The project uses a `Protocol` as an interface:

```python
class ActionPolicy(Protocol):
    def decide(
        self,
        state: GameState,
        rng: random.Random,
    ) -> ActionDecision:
        ...
```

The state machine depends on this contract, not on a specific implementation.

```text
StateMachine
    ↓
ActionPolicy
    ├── HeuristicPolicy
    ├── LegendsPolicy
    └── TrainedLegendsPolicy
```

This decoupling allows the decision method to be replaced without rewriting possession resolution.

### What `Protocol` Means

A `Protocol` from `typing` defines a **structural interface**. In languages such
as Java or C#, a class normally has to declare that it implements an interface.
In Python, a structural protocol says:

> "A class is compatible if it exposes the required shape."

The protocol in this project requires only a method:

```python
class ActionPolicy(Protocol):
    def decide(
        self,
        state: GameState,
        rng: random.Random,
    ) -> ActionDecision:
        ...
```

The `...` is Python notation used in a method stub. It does not perform a
calculation and is not the same as `pass`. It indicates that the protocol
describes a method signature but does not provide an implementation.

`HeuristicPolicy`, `LegendsPolicy`, and `TrainedLegendsPolicy` do not need to
write `class HeuristicPolicy(ActionPolicy)`. If they define a compatible
`decide(...)` method, static type checking understands that they implement the
contract.

This is an example of structural typing:

```python
def run_policy(policy: ActionPolicy, state: GameState, rng: random.Random):
    return policy.decide(state, rng)


run_policy(HeuristicPolicy(), state, rng)
run_policy(LegendsPolicy(), state, rng)
run_policy(trained_policy, state, rng)
```

The function does not need separate `if` branches for each implementation.
It uses the shared method name and return type.

`Protocol` should not be confused with runtime inheritance:

- inheritance says "this class derives from that class";
- protocol typing says "this object has the methods with this shape";
- a protocol can be checked by a type checker;
- `@runtime_checkable` is needed if `isinstance(protocol_instance, ProtocolName)`
  is also intended at runtime.

The project currently uses `Protocol` as static documentation and as a design
boundary, not as an inheritance hierarchy.

### Why `ActionDecision` Is a `dataclass`

The result of a policy is more expressive than a raw string:

```python
@dataclass(frozen=True)
class ActionDecision:
    action_type: str
    target_player: LivePlayer | None = None
    direction: Direction | None = None
```

This data structure says that a decision may contain:

- an action type;
- an optional pass receiver;
- an optional movement direction.

Some valid examples are:

```python
ActionDecision("SHOOT")
# action_type="SHOOT", target_player=None, direction=None

ActionDecision("PASS", target_player=receiver)
# action_type="PASS", target_player=receiver, direction=None

ActionDecision("MOVE", direction=Direction.NE)
# action_type="MOVE", target_player=None, direction=Direction.NE
```

`@dataclass(frozen=True)` creates an immutable value object:

- fields are generated in `__init__`;
- `__repr__` is generated for debugging;
- `__eq__` can compare field values;
- assigning `decision.action_type = "PASS"` raises `FrozenInstanceError`.

Immutability is useful because the state machine should consume the decision
instead of modifying it during resolution.

Finally, the type hints `LivePlayer | None` and `Direction | None` are unions:
`None` is a valid value. Python 3.10 or newer is required for this syntax.

---

## 4. Baseline: `HeuristicPolicy`

`HeuristicPolicy` preserves the original probabilistic behavior.

The flow is:

```python
action_type = decide_handler_action(state, rng)
```

If the action is:

- `PASS`: select a receiver;
- `MOVE`: select a direction;
- `SHOOT`: execute the shot.

This policy does not calculate an expected value for all alternatives.

It uses practical rules and random draws to answer one decision at a time.

### Data Flow Inside `_decide_action`

The state machine asks which policy should be used for the current attacking
team:

```python
policy: ActionPolicy = (
    self.legends_policy
    if state.attacking_team.team_id in self.legends_team_ids
    else self.heuristic_policy
)
return policy.decide(state, self.rng)
```

Suppose the current state is:

```python
state.attacking_team.team_id == "lal"
self.legends_team_ids == {"lal"}
```

The expression chooses `legends_policy`. If the set instead contains only
`"bos"`, the Lakers receive `heuristic_policy`.

This allows the project to configure Legends independently for either side:

```python
# heuristic versus heuristic
legends_team_ids = set()

# Lakers use Legends, Celtics use the heuristic
legends_team_ids = {"lal"}

# Celtics use Legends, Lakers use the heuristic
legends_team_ids = {"bos"}

# both teams use Legends
legends_team_ids = {"lal", "bos"}
```

The two-team scope is the reason `MatchRunner` calculates a set of team IDs
instead of only a Boolean Legends switch.

### The Baseline Branches in Detail

`HeuristicPolicy.decide()` performs three operations:

```python
action_type = decide_handler_action(state, rng)

if action_type == "PASS":
    receiver = resolve_pass_teammate(...)
    return ActionDecision("PASS", target_player=receiver)

if action_type == "MOVE":
    direction = decide_move_direction(state, handler, rng)
    return ActionDecision("MOVE", direction=direction)

return ActionDecision("SHOOT")
```

The policy asks a helper for the action type and then a second helper for the
details needed to execute that action.

For example, if `decide_handler_action()` returns `"PASS"`, the policy must
still answer:

> Which teammate receives the pass?

If it returns `"MOVE"`, it must answer:

> Which direction should the handler move?

If it returns `"SHOOT"`, no target or direction is necessary.

---

## 5. What Are Heuristics

A heuristic is a practical rule used to choose or calculate an outcome without solving the entire problem exactly.

The project has two types.

### Selection Heuristics

- choose the ball handler;
- choose between shoot, pass, and move;
- choose the receiver;
- choose a movement direction.

### Resolution Heuristics

- determine whether the pass was intercepted;
- determine whether the movement was stripped;
- determine whether the shot was made;
- calculate points;
- calculate the possession change.

Conceptual example:

```text
State
  -> action decision
  -> probabilistic draw
  -> outcome
  -> match update
```

---

## 6. Attributes Used by the Heuristics

| Attribute | Use |
|---|---|
| `usage_rate` | influences ball-handler selection |
| `two_pt_pct` | influences two-point shots |
| `three_pt_pct` | influences three-point shots |
| `turnover_rate` | represents the risk of losing the ball |
| `steal_rate` | represents defensive risk |
| `block_rate` | influences blocks |
| `foul_rate` | influences fouls |
| `clutch` | influences clutch situations |
| `current_stamina` | represents fatigue |

Example of ball-handler selection:

| Player | Usage |
|---|---:|
| A | 25 |
| B | 18 |
| C | 12 |

The weights are not equal:

```text
P(A) > P(B) > P(C)
```

This means that A has the greatest chance of controlling the ball, but the outcome remains probabilistic.

### Why a Weight Is Not Automatically a Probability

The raw weight `25` does not mean "25 percent". It is a relative value.
The probability is obtained by dividing each weight by the sum:

```text
P(A) = 25 / (25 + 18 + 12) = 25 / 55 = 0.4545
P(B) = 18 / 55 = 0.3273
P(C) = 12 / 55 = 0.2182
```

The sum is one:

```text
0.4545 + 0.3273 + 0.2182 = 1.0000
```

The result is then consumed by `rng.choices`. Conceptually:

```python
chosen = rng.choices(
    population=["A", "B", "C"],
    weights=[25, 18, 12],
    k=1,
)[0]
```

Python normally implements this operation by:

1. summing the weights;
2. selecting a random value from `0` to the total;
3. walking through the cumulative weights;
4. returning the population item where the random value lands.

This is called weighted sampling, because every item has a positive chance
but the probability is not necessarily equal.

### Code and Probability Example

Suppose the weights are the values from the previous table. A didactic implementation could convert the weights into probabilities as follows:

```python
usage = {
    "A": 25,
    "B": 18,
    "C": 12,
}

total = sum(usage.values())
probability = {
    player: weight / total
    for player, weight in usage.items()
}

print(total)
# 55

print(probability)
# {"A": 0.4545, "B": 0.3273, "C": 0.2182}
```

The draw would be approximately:

```text
0.000 to 0.454 -> A
0.454 to 0.782 -> B
0.782 to 1.000 -> C
```

With a real implementation based on `random.Random`, a fixed seed produces the same sequence of draws.

```python
import random

rng = random.Random(123)
draw = rng.random()

if draw < 0.4545:
    handler = "A"
elif draw < 0.7818:
    handler = "B"
else:
    handler = "C"

print(f"draw={draw:.4f}, handler={handler}")
```

---

## 7. Resolving a Possession

`StateMachine.resolve_possession()` follows this cycle:

```text
1. ensure that a ball handler exists;
2. ask the policy which action to execute;
3. resolve the action through the heuristics;
4. consume time;
5. record the action;
6. end or continue the possession.
```

Typical effects:

- successful pass: changes the ball handler;
- intercepted pass: changes possession;
- strip: changes possession;
- made basket: adds points and changes possession;
- missed shot: changes possession directly in the current implementation;
- end of quarter: ends the period cycle.

### Atomic State Transitions

The state machine mutates a small number of fields for each action:

```text
PASS success
  active_handler_id = receiver.player_id
  last_passer_id = handler.player_id

PASS intercepted
  possession_team_id = defending team
  active_handler_id = intercepting defender

MOVE success
  handler.court_pos = handler.court_pos.move(direction)

MOVE stripped
  possession_team_id = defending team
  active_handler_id = stripping defender

MADE shot
  attacking_team.score += points
  possession_team_id = defending team
  pending_kickoff = True

MISSED shot
  possession_team_id = defending team
```

A mutation is not allowed to remain inconsistent with the game log. Before a
transition is completed, the state machine creates an `ActionLog` containing:

- action type;
- acting player;
- target or defender where relevant;
- result;
- direction;
- shot type;
- points;
- duration.

For example:

```python
ActionLog(
    type="PASS",
    player="handler-1",
    target_player="receiver-2",
    result="success",
    duration_s=1.5,
)
```

The possession log then groups several atomic actions:

```text
PossessionLog
  ├── ActionLog(PASS, success)
  ├── ActionLog(MOVE, success)
  └── ActionLog(SHOOT, made, 3 points)
```

This hierarchy explains the data contract:

```text
MatchLog
  └── QuarterLog
       └── PossessionLog
            └── ActionLog
```

### Numerical Example of One Possession

Assume:

```text
Ball handler: player A
Shot clock: 8 seconds
Score: 40 to 38
Policy: LegendsPolicy
```

Legends calculates:

```text
shoot: 1.14
pass: 1.08
move east: 1.22
```

It selects move east. The state machine moves the handler one court cell and
consumes two seconds:

```text
shot_clock: 8 -> 6
active_handler_id: unchanged
```

On the next loop iteration, the policy evaluates the position again. Its
shooting value may now be higher or lower depending on the position and
attributes.

This demonstrates why a policy is reevaluated: a game state does not remain
static while the ball handler performs a sequence of actions.

---

# 8. Legends by Expected Value

`LegendsPolicy` does not learn from data.

It implements an explicit expected-value comparison.

The agent evaluates:

1. shooting;
2. passing;
3. moving.

## Shooting

```text
value = expected points for the shot
```

Example:

```text
Two-point shot:
probability = 55%
points = 2

expected value = 0.55 × 2 = 1.10
```

```text
Three-point shot:
probability = 38%
points = 3

expected value = 0.38 × 3 = 1.14
```

In this example, the three-point shot has the higher expected value.

### Complete Code Example

The snippet below corresponds to the comparison performed by `LegendsPolicy`:

```python
candidates = [
    (1.10, "SHOOT"),
]

turnover_probability = 0.10
receiver_shot_value = 1.20
candidates.append(
    (
        (1.0 - turnover_probability) * receiver_shot_value,
        "PASS",
    )
)

strip_probability = 0.15
best_move_shot_value = 1.30
candidates.append(
    (
        (1.0 - strip_probability) * best_move_shot_value,
        "MOVE",
    )
)

print(candidates)
# [(1.10, "SHOOT"), (1.08, "PASS"), (1.105, "MOVE")]

best_score = max(score for score, _ in candidates)
best_decisions = [
    decision
    for score, decision in candidates
    if score == best_score
]

print(f"best_score={best_score:.3f}")
print(f"best_decisions={best_decisions}")
# best_score=1.105
# best_decisions=["MOVE"]
```

In this simplified example, moving beats shooting by only `1.105 - 1.100 = 0.005 points`.

If the scores were identical:

```python
import random

candidates = [
    (1.10, "SHOOT"),
    (1.10, "PASS"),
    (1.10, "MOVE"),
]

best_score = max(score for score, _ in candidates)
best_decisions = [
    decision
    for score, decision in candidates
    if score == best_score
]

rng = random.Random(123)
print(rng.choice(best_decisions))
```

Using `rng.choice` prevents a tie from depending on list order and preserves reproducibility when the seed is known.

## Passing

```text
pass value =
    (1 - turnover probability)
    × receiver expected points
```

Example:

```text
receiver: 1.20 expected points
turnover probability: 10%

value = 0.90 × 1.20 = 1.08
```

The policy chooses the teammate with the highest expected shot value and applies the pass risk.

## Moving

For each legal direction:

```text
move value =
    (1 - strip probability)
    × expected points at the new position
```

Example:

```text
new value = 1.30
strip probability = 15%

value = 0.85 × 1.30 = 1.105
```

## Final Selection

Each alternative becomes a pair:

```text
(value, ActionDecision)
```

The policy compares the values and chooses the largest one.

If there is a tie:

```python
rng.choice(best_decisions)
```

Shot probability also accounts for distance: beyond the three-point arc, it is
multiplied by a quadratic range factor, floored at `0.08`. This penalizes deep
heaves in both the expected-value comparison and shot resolution.

## Difference from the Baseline

| Aspect | HeuristicPolicy | LegendsPolicy |
|---|---|---|
| Uses probabilistic rules | ✅ | ✅ |
| Compares alternatives | no | ✅ |
| Calculates shot value | partially | ✅ |
| Discounts turnover on passes | by heuristic | in the calculation |
| Discounts stripping on movement | by heuristic | in the calculation |
| Learning through training | no | no |

`LegendsPolicy` is a rule- and calculation-based policy, not a Machine Learning policy.

---

# 9. Reinforcement Learning

Reinforcement Learning is a technique in which an agent learns a policy through interaction with an environment.

| Element | In the Project |
|---|---|
| Environment | `LegendsPossessionEnv` |
| Agent | PPO model |
| State | observation of positions and attributes |
| Action | shoot, pass, or move |
| Reward | change in the point differential |
| Policy | neural network after training |

Flow:

```text
Match state
  -> neural network
  -> action
  -> heuristics resolve
  -> reward
  -> policy update
```

---

# 10. Gymnasium Environment

The `rl_environment.py` file implements the environment.

It must provide:

- `reset()`: start an episode;
- `step(action)`: apply an action;
- `action_masks()`: indicate legal actions;
- observation;
- reward;
- episode limits.

## `reset()`

The environment:

1. creates a `MatchRunner`;
2. identifies the controlled team;
3. resets the decision counter;
4. advances possessions using heuristics;
5. stops when the controlled team has the ball;
6. returns the observation.

## `step(action)`

Each step represents a decision by the agent:

```text
1. convert the index into an ActionDecision;
2. calculate the previous differential;
3. resolve the agent’s decision;
4. advance the opponent using heuristics;
5. wait until the controlled team has another offensive possession;
6. calculate the new differential;
7. calculate the reward;
8. return a new observation.
```

### The Gymnasium Return Contract

Modern Gymnasium environments return five values from `step()`:

```python
observation, reward, terminated, truncated, info
```

The Robô Cestinha implementation returns exactly that shape:

```python
return (
    observation_for_state(self._runner.state),
    reward,
    False,
    truncated,
    info,
)
```

The fields mean:

- `observation`: the next 66-value vector;
- `reward`: the change in the controlled team’s point differential;
- `terminated`: always `False` in this implementation;
- `truncated`: `True` when an episode or transition limit is reached;
- `info`: diagnostic values such as score differential, action, and transitions.

The implementation distinguishes only:

```text
episode_steps >= max_episode_steps
```

and:

```text
transitions >= max_transitions_per_step
```

No terminal game flag is returned. In RL terms, the Gymnasium episode is
truncated for control and reproducibility rather than terminated by a real
four-quarter game result.

### Numerical `step()` Example

Suppose the controlled team enters a step with:

```text
score differential = 4
episode step = 20
transitions used = 1
```

The agent chooses action `0`, meaning `SHOOT`. The player's shot is made for
two points, and the opponent does not score before the controlled team receives
the next possession:

```text
previous differential = 4
new differential = 6
reward = 6 - 4 = 2
```

The environment returns an observation, `2.0`, `False`, `False`, and info:

```python
{
    "score_difference": 6,
    "transitions": 2,
    "action": 0,
}
```

Now suppose the controlled team loses three points to the opponent and scores
nothing:

```text
previous differential = 4
new differential = 1
reward = 1 - 4 = -3
```

The numerical reward can therefore be positive or negative depending on the
real point differential. It is not a binary "win" or "lose" signal.

---

# 11. 66-Value Observation

The environment converts `GameState` into a 66-number vector.

The vector contains:

- normalized shot clock;
- normalized game clock;
- normalized quarter;
- normalized scores;
- normalized point differential;
- ball-handler position;
- ball-handler attributes;
- teammates’ positions and attributes;
- defenders’ positions and attributes.

Normalization examples:

```text
shot_clock / 24
game_clock / quarter duration
score / 100
position X / court width
```

Normalization prevents some variables from having a much larger scale than others.

### Numerical Example of the Vector

Consider the following hypothetical values:

```text
shot_clock = 12.0
game_clock = 600.0
quarter = 3
controlled team score = 64
opponent score = 58
differential = 6
ball-handler position X = 7
ball-handler position Y = 2
2P% = 0.52
3P% = 0.37
turnover = 0.11
stamina = 0.80
usage = 0.28
```

The first six encoded values would be:

```python
observation_prefix = [
    12.0 / 24.0,   # 0.5000
    600.0 / 720.0, # 0.8333
    3.0 / 4.0,     # 0.7500
    64.0 / 100.0,  # 0.6400
    58.0 / 100.0,  # 0.5800
    6.0 / 100.0,   # 0.0600
]
```

Next, the ball handler occupies seven positions:

```python
handler_features = [
    7.0 / 9.0,  # normalized position X
    2.0 / 5.0,  # normalized position Y
    0.52,       # two-point percentage
    0.37,       # three-point percentage
    0.11,       # turnover
    0.80,       # stamina
    0.28,       # usage
]

observation = observation_prefix + handler_features
print(len(observation))
# 13
```

The real vector continues with teammates and defenders until it reaches 66 numbers.

### Exact Vector Layout

The length can be calculated directly from `rl_features.py`:

```text
prefix                    6 values
ball handler              7 values
four teammates             28 values
five defenders             25 values
-------------------------------
total                     66 values
```

The ball handler contains:

```text
[position_x, position_y, 2P%, 3P%, turnover, stamina, usage]
```

Therefore:

```text
7 values × 1 handler = 7
7 values × 4 teammates = 28
5 values × 5 defenders = 25
6 + 7 + 28 + 25 = 66
```

The teammates do not preserve missing-slot padding explicitly. The code
appends each on-court teammate until all available features are included.
For a fixed positional schema, this matters: changing the number of teammates
would change the vector layout.

Defenders use only five fields:

```text
[position_x, position_y, steal_rate, block_rate, foul_rate]
```

They do not receive two-point percentage or three-point percentage fields.
The vector is specifically designed around offensive state and defensive
pressure.

```python
import numpy as np

observation = np.asarray(observation, dtype=np.float32)
print(observation.dtype)
# float32
print(observation.shape)
# (13,)
```

---

# 12. Action Space

The agent has `Discrete(13)`.

| Index | Action |
|---:|---|
| 0 | shoot |
| 1 | pass to teammate 1 |
| 2 | pass to teammate 2 |
| 3 | pass to teammate 3 |
| 4 | pass to teammate 4 |
| 5 | move north |
| 6 | move northeast |
| 7 | move east |
| 8 | move southeast |
| 9 | move south |
| 10 | move southwest |
| 11 | move west |
| 12 | move northwest |

Teammates are considered in the current order of players on the court.

### Converting an Index into a Decision

The environment does not pass the number directly to the engine. It translates the index into `ActionDecision`:

```python
def decision_from_action(state, action: int):
    if action == 0:
        return ActionDecision("SHOOT")

    if 1 <= action < 5:
        teammates = [
            player
            for player in state.attacking_team.get_on_court_players()
            if player.player_id != state.active_handler_id
        ]
        return ActionDecision(
            "PASS",
            target_player=teammates[action - 1],
        )

    direction = MOVE_DIRECTIONS[action - 5]
    return ActionDecision("MOVE", direction=direction)
```

Examples:

```python
# action = 0  -> SHOOT
# action = 2  -> PASS to the second available teammate
# action = 12 -> MOVE NW
```

The real function in `rl_features.py` first checks whether the action is within the space and marked as valid by the mask.

---

# 13. Action Mask

Not every action is legal in every state.

`action_mask(state)` returns a Boolean vector with 13 positions.

Example:

```text
[True, True, True, False, False,
 True, False, True, True, False,
 False, True, False]
```

The mask prevents:

- passes to nonexistent players;
- movements outside the court;
- shots from the backcourt, unless it is clutch time (last five minutes of the
  fourth quarter or overtime, regardless of score), the game clock has at most
  ten seconds remaining, or the shot clock has at most two seconds remaining;
- actions that do not correspond to the current state.

`MaskablePPO` applies the mask before calculating the probability distribution.

### Mask Example

Suppose there are four teammates on the court and the handler is in the
frontcourt, but only two movement directions are legal. The mask could be:

```python
import numpy as np

mask = np.zeros(13, dtype=np.bool_)
mask[0] = True  # shooting is allowed in the frontcourt

# Two teammates can receive the pass
mask[1:3] = True

# Only north and east are legal movements
mask[5] = True  # north
mask[7] = True  # east

print(mask)
# [ True  True  True False False  True False  True
#   False False False False False ]
```

The available indices would be calculated as follows:

```python
action_names = [
    "SHOOT",
    "PASS_1", "PASS_2", "PASS_3", "PASS_4",
    "MOVE_N", "MOVE_NE", "MOVE_E", "MOVE_SE",
    "MOVE_S", "MOVE_SW", "MOVE_W", "MOVE_NW",
]

legal_actions = [
    action_names[index]
    for index, is_legal in enumerate(mask)
    if is_legal
]

print(legal_actions)
# ["SHOOT", "PASS_1", "PASS_2", "MOVE_N", "MOVE_E"]
```

From the backcourt, shooting is masked unless the game is in clutch time, the
game clock has at most ten seconds remaining, or the shot clock has at most two
seconds remaining. In the real code, the vector is produced by
`action_mask(state)` in `rl_features.py`.

---

# 14. Reward

Before the decision:

```text
previous differential =
    controlled-team points
    - opponent points
```

After the decision and the opponent possessions:

```text
current differential =
    controlled-team points
    - opponent points

reward =
    current differential - previous differential
```

Example:

```text
Before: differential = +3
After: differential = +6

Reward = +3
```

Another example:

```text
Before: differential = +3
After: differential = +1

Reward = -2
```

### Direct Implementation of the Method

The environment implements the calculation using the differential before and after the controlled possession:

```python
def score_difference(self):
    own_score = self.controlled_team.score
    other_score = self.opponent_team.score
    return own_score - other_score


previous_difference = score_difference()

# resolve the agent decision
# resolve opponent possessions through heuristics

reward = float(score_difference() - previous_difference)
```

Complete example:

```python
def calculate_reward(previous_score_difference, current_score_difference):
    return float(current_score_difference - previous_score_difference)

reward = calculate_reward(
    previous_score_difference=3,
    current_score_difference=6,
)
print(reward)
# 3.0

reward = calculate_reward(
    previous_score_difference=3,
    current_score_difference=1,
)
print(reward)
# -2.0
```

## Why Use This Reward

- measures actual scoring;
- does not artificially reward shooting or passing;
- encourages scoring;
- penalizes opponent fast breaks;
- converts the scoreboard into a learning signal.

---

# 15. What the Agent Does Not Learn

In this first version, the agent learns offensive decisions only.

It does not directly control:

- defense;
- rebounds;
- substitutions;
- free throws;
- off-ball movement;
- fouls;
- complete overtime.

The opponent continues to use heuristics.

Therefore, the model learns within the simulator’s current rules.

---

# 16. PPO

PPO stands for **Proximal Policy Optimization**.

The core idea is to improve the policy without allowing excessively large changes in a single update.

## Start with the Learning Problem

Imagine the agent is controlling the ball handler. It sees a simplified
description of the court and must choose an action:

```text
State:
  the controlled team is ahead by 2
  8 seconds remain on the shot clock
  the handler is outside the three-point area

Available actions:
  SHOOT, PASS to teammate 1, PASS to teammate 2,
  MOVE north, MOVE east, ...
```

The agent does not receive a hand-written instruction such as "pass when a
teammate is open." Instead, it repeatedly:

1. reads the current state;
2. chooses an action;
3. lets the simulator resolve that action and the following opponent actions;
4. receives a numerical reward based on the change in score differential;
5. uses many such examples to adjust its policy.

The agent is not given the correct action for each state. It learns from the
outcomes of its own choices.

### One Learning Example

Suppose that, for a particular state, the model currently assigns these
probabilities to legal actions:

| Action | Probability before training update |
|---|---:|
| SHOOT | 0.50 |
| PASS to teammate 1 | 0.30 |
| MOVE east | 0.20 |

During exploration, it selects `PASS to teammate 1`. The opponent later scores
two points and ties the game, so the controlled team's point differential
changes from `+2` to `0`:

```text
reward = new differential - previous differential
       = 0 - 2
       = -2
```

This is evidence that this particular decision sequence had a poor result.
It does **not** prove that passing is always bad. The result could also depend
on the state, the receiver, the opponent's response, and random shot outcomes.
The model must collect many experiences before generalizing.

On another turn, with the same or a similar observation, `PASS to teammate 1`
might lead to a made basket and reward `+2`. Learning balances outcomes across
many states and episodes; it does not memorize a single play as universally
good or bad.

### Exploration Versus Exploitation

During training, the agent needs to explore:

- **exploration:** try actions whose quality is not yet known;
- **exploitation:** prefer actions the current model believes are good.

If it only exploits, it may keep choosing the first action that seemed
successful and never discover a better one. If it only explores, it behaves
almost randomly and does not use what it has learned.

PPO's policy normally represents probabilities over actions. Sampling from
those probabilities provides exploration during training. In the project's
inference adapter, `deterministic=True` asks the model to choose its
highest-probability valid action instead.

Neural-network flow:

```text
66 features
  -> neural network
  -> probabilities for 13 actions
  -> mask removes illegal actions
  -> selected action
```

During training, actions can be sampled from the probability distribution.

During project inference:

```python
deterministic=True
```

This makes the model choose the most appropriate action instead of randomly sampling an action.

### Policy, Actor, and Critic

PPO is described as an actor-critic method:

- the **actor** chooses which action to take;
- the **critic** estimates how valuable a state or the remaining trajectory is;
- the policy distribution is updated toward actions with an advantage.

In a simple actor-critic view:

```text
State -> actor  -> action probabilities
      -> critic -> value estimate
```

The implementation of `MlpPolicy` learns both behaviors as neural-network
heads. A high-level objective is:

```text
Policy loss:
  improve actions that outperform the critic's baseline

Value loss:
  improve the critic's prediction of returns

Entropy term:
  preserve exploration
```

The entropy term is important in the beginning of training. If the policy
concentrates immediately on one action, it may stop exploring different
possibilities.

### Advantage Intuition

An advantage answers:

> Was this action better than the average action in this state?

The environment gives an immediate reward after a decision. However, the
long-term quality of an action also depends on what happens afterward. A
simplified return is a discounted sum of future rewards:

```text
return = r₀ + gamma × r₁ + gamma² × r₂ + ...
```

Here, `r₀` is the reward from the current decision, `r₁` is the next reward,
and `gamma` (between 0 and 1) controls how much future rewards matter.

For example, if:

```text
current reward r₀ = +2
next reward r₁ = -1
gamma = 0.9

return = 2 + 0.9 × (-1) = 1.1
```

The critic estimates the expected return from a state. The advantage compares
the observed return with that estimate:

```text
advantage = return - critic's estimate
```

Suppose the critic expected `0.5`, but the observed return was `1.1`:

```text
advantage = 1.1 - 0.5 = +0.6
```

The action did better than expected, so the actor should generally become more
likely to choose it in similar states. If the observed return had been `-1.0`:

```text
advantage = -1.0 - 0.5 = -1.5
```

the action did worse than expected, so the actor should generally become less
likely to choose it in similar states.

These are teaching examples, not values reported by the project's trained
model. In the actual implementation, PPO calculates returns and advantages
over rollout data rather than using one manually chosen number.

PPO implementations commonly estimate advantages using Generalized Advantage
Estimation (GAE). GAE balances:

- low bias and high variance: look more directly at actual outcomes;
- low variance and high bias: rely more heavily on the critic.

### Why "Proximal"?

PPO updates the policy gradually.

For each action, it calculates a ratio:

```text
ratio = probability under new policy
      / probability under old policy
```

The ratio is `1.0` when the action has the same probability under both policies.

A simplified PPO objective is:

```text
objective =
    min(
        ratio * advantage,
        clip(ratio, 1 - epsilon, 1 + epsilon) * advantage
    )
```

If `epsilon = 0.2`, the **clipped ratio used by the objective** is constrained
to `[0.8, 1.2]`. The raw probability ratio itself can still be outside this
range; clipping limits how much it can affect the policy objective.

The clipping applies to the **objective used to update the policy**, not as a
hard rule that directly overwrites an action probability. The optimizer still
updates neural-network parameters from many samples.

Numeric example with a positive advantage:

```text
advantage = +2
old probability = 0.20
new probability = 0.30

ratio = 0.30 / 0.20 = 1.5
clip = 1.2
unclipped objective = 1.5 × 2 = 3.0
clipped objective = min(3.0, 1.2 × 2) = 2.4
```

Because the advantage is positive, PPO wants to raise this action's
probability. The clipping prevents the objective from encouraging an
excessively large increase in this update.

For a negative advantage, the minimum in the objective matters. Suppose:

```text
advantage = -2
old probability = 0.20
new probability = 0.30
ratio = 1.5
clipped ratio = 1.2
unclipped objective = 1.5 × (-2) = -3.0
clipped objective = min(-3.0, 1.2 × (-2)) = -3.0
```

Here, the update is already moving in an undesirable direction for a negative
advantage, so the clipped objective uses the more conservative value. If the
new probability instead fell to `0.10`, the ratio would be `0.5` and clipping
would limit the other side:

```text
ratio = 0.10 / 0.20 = 0.5
clipped ratio = 0.8
unclipped objective = 0.5 × (-2) = -1.0
clipped objective = min(-1.0, 0.8 × (-2)) = -1.6
```

These equations explain the intuition for PPO's clipped objective. The
library's full loss also includes value-function and entropy terms.

### Training Versus Inference

During training:

- the agent observes a state;
- explores an action;
- obtains a reward;
- stores trajectory data;
- calculates advantages;
- updates the policy in bounded batches;
- repeats.

During inference:

```python
action, _ = model.predict(
    observation,
    action_masks=action_mask(state),
    deterministic=True,
)
```

There is no gradient update in that call. The environment is not being used to
learn continuously; the call asks the already trained network for an action.

### What PPO Does Not Mean Here

PPO does not directly change the basketball rules or shot resolver. It learns
which legal offensive action to request. The state machine and existing
heuristics still resolve the selected action.

Also, training is not "the computer watches NBA games and copies a player."
This training script interacts with the project's simulated environment:

```text
agent action -> project simulator -> score-difference reward -> PPO update
```

Consequently, the agent learns strategies that work under this simulator's
rules and simplifications. That is different from proving that it has learned
real-world basketball strategy.

---

# 17. MaskablePPO

The project uses `MaskablePPO`, not just traditional PPO.

Without a mask:

- the agent could waste experience on invalid actions;
- passes could target nonexistent players;
- movements could leave the court.

With a mask:

- only valid actions receive probability;
- training is more efficient;
- inference produces actions that the engine can understand.

## A Mask Is a Rule, Not Advice

A mask answers:

> "Can this action be executed in this state?"

It does **not** answer:

> "Is this action strategically good?"

For example, `SHOOT` can be legal even if the shooter's expected points are
low. A pass can be legal even if the teammate is poorly positioned. The agent
still has to learn which valid action tends to produce better rewards.

In the current action encoding:

```text
0       = shoot
1 to 4  = pass to one of up to four teammates
5 to 12 = move in one of eight directions
```

The code always marks action `0` (shoot) as legal. It marks pass indices only
for teammates currently available on court, up to four. It marks movement
indices only for directions returned by `legal_move_directions()`.

### Example: Masking an Edge-of-Court Move

Suppose the ball handler is at the left edge of the grid. A move west would
leave the court, so the mask disables that move. If north and east are both
legal, they remain enabled:

```text
Candidate action: MOVE_W
Court check:      outside court
Mask value:       False

Candidate action: MOVE_N
Court check:      inside court and closer to target rim
Mask value:       True
```

The exact action indices are:

```text
MOVE_N  -> index 5
MOVE_W  -> index 11
```

The mask calculation uses the current `GameState`, the handler's position,
occupied cells, and the legal-move helper. It is recalculated when the agent
asks for actions in a new state.

### What Happens to Probabilities?

Imagine the neural network would otherwise assign:

| Action | Initial probability | Legal? |
|---|---:|---|
| SHOOT | 0.35 | yes |
| PASS 1 | 0.25 | yes |
| PASS 2 | 0.15 | no |
| MOVE N | 0.15 | no |
| MOVE E | 0.10 | yes |

The illegal probabilities are removed. The remaining probabilities are
renormalized to sum to `1.0`:

```text
sum of legal probabilities = 0.35 + 0.25 + 0.10 = 0.70

P(SHOOT | legal) = 0.35 / 0.70 = 0.50
P(PASS 1 | legal) = 0.25 / 0.70 ≈ 0.357
P(MOVE E | legal) = 0.10 / 0.70 ≈ 0.143
```

The agent can then sample or select among those legal actions. This example
explains the idea; `MaskablePPO` performs the masking internally.

### Two Safety Layers

The project checks legality in two places:

1. `action_mask(state)` tells `MaskablePPO` which actions it may choose.
2. `decision_from_action(state, action)` checks the action again and raises a
   `ValueError` if an invalid or masked action is supplied.

The second check is useful even though the model receives a mask: it protects
the engine from invalid calls by other code or mistakes in action conversion.

---

# 18. Training Configuration

The training script is [`backend/scripts/train_legends_rl.py`](../backend/scripts/train_legends_rl.py).
It loads the processed team and player catalog, validates it, builds the
environment, trains the policy, saves the model, and evaluates the resulting
policy against two baselines.

## Training Lifecycle

```mermaid
flowchart TD
    Catalog[Processed teams and players]
    Validate[Validate data contracts]
    Runner[Create MatchRunner factory]
    Env[Create LegendsPossessionEnv]
    Train[MaskablePPO learns through env]
    Save[Save model ZIP]
    Eval[Compare policies on evaluation seeds]
    Manifest[Save evaluation JSON]

    Catalog --> Validate --> Runner --> Env --> Train --> Save
    Save --> Eval --> Manifest
```

In order, the script:

1. loads `players.json` and `teams.json`;
2. validates the catalog using the processed-data schemas;
3. checks that the requested team IDs exist;
4. creates a factory that builds a seeded `MatchRunner`;
5. creates `LegendsPossessionEnv` for the selected side;
6. trains `MaskablePPO`;
7. saves the model;
8. evaluates heuristic, Legends EV, and PPO on reserved seeds;
9. writes a JSON manifest with configuration and results.

## Example Training Command

```bash
PYTHONPATH=backend/src uv run python backend/scripts/train_legends_rl.py \
  --home-team lal \
  --away-team bos \
  --side home \
  --timesteps 200000 \
  --eval-runs 30 \
  --eval-iterations 400 \
  --output models/legends-ppo
```

This requests:

- Lakers as the home team and Celtics as the away team;
- control of the home team's offense;
- 200,000 environment timesteps for training;
- 30 evaluation runs per policy;
- a limit of 400 normal-play transitions per evaluation simulation;
- model output under `models/legends-ppo`.

**Important:** `200000` timesteps means environment interactions/actions, not
200,000 complete basketball matches. Each environment step corresponds to one
controlled decision plus any heuristic transitions needed before the
controlled team has possession again.

The script's argument defaults include:

```text
--timesteps        200000
--seed             0
--eval-runs        30
--eval-iterations  400
```

These are project defaults, not values required by PPO. Increasing the number
of timesteps gives the model more interactions but does not guarantee better
performance.

## Runner Factory and Environment

The script defines a factory:

```python
def runner_factory(seed: int) -> MatchRunner:
    return MatchRunner(
        LiveTeam.from_team_and_players(home, players),
        LiveTeam.from_team_and_players(away, players),
        seed=seed,
    )
```

The environment can call this factory with a seed when it resets, creating a
fresh match state. Then the script chooses which team is controlled:

```python
env = LegendsPossessionEnv(
    runner_factory,
    controlled_side=args.side,
)
```

## Constructing the PPO Model

The model is constructed like this:

```python
model = MaskablePPO(
    "MlpPolicy",
    env,
    seed=args.seed,
    n_steps=512,
    batch_size=64,
    verbose=1,
)
```

What each argument means:

| Argument | Meaning |
|---|---|
| `"MlpPolicy"` | use a multilayer perceptron to map observations to actions |
| `env` | the environment in which the agent learns |
| `seed` | seed for reproducible model-side randomness |
| `n_steps=512` | collect rollout experience before an update |
| `batch_size=64` | split rollout samples into optimization batches |
| `verbose=1` | print training progress |

Training starts with:

```python
model.learn(total_timesteps=args.timesteps)
```

Conceptually, learning repeats:

```text
collect states, actions, and rewards
estimate which actions did better than expected
update the actor and critic
repeat until the requested interaction limit
```

This is pseudocode, not a literal project function. `MaskablePPO` implements
the rollout buffer, advantage calculation, gradient updates, and neural-network
optimization.

## What Is One Timestep?

One timestep is one `env.step(action)` call. It is not necessarily one
animation frame or one complete possession.

In this environment, a step:

1. applies one action from the controlled team;
2. advances opponent actions with the baseline heuristic until the controlled
   team gets the ball again, subject to a transition limit;
3. returns the new observation and score-differential reward.

Example:

```text
Environment step 1:
  controlled action: PASS
  pass succeeds, so the controlled team still has possession
  no opponent transition is needed yet
  returned reward: 0

Environment step 2:
  controlled action: SHOOT
  controlled team scores 2
  opponent takes possession and scores 3
  controlled team gets the ball again
  score-differential change during this step: +2 - 3 = -1
  returned reward: -1
```

The number of underlying transitions can vary. That means 200,000 timesteps
are not 200,000 equivalent possessions.

This example also illustrates **delayed credit assignment**. The successful
pass may help create the later basket, but the pass step itself returns zero
because the scoreboard has not changed yet. PPO must learn from the sequence
of observations and rewards to associate earlier decisions with later
outcomes.

## Rollout, `n_steps`, and `batch_size`

With `n_steps=512`, PPO collects rollout experience before running an update.
It does not necessarily collect 512 different matches. A rollout is a batch of
experience records such as:

```text
(observation, action, reward, next_observation, action_mask)
```

`batch_size=64` controls how samples from that rollout are grouped during
optimization. They control different phases:

```text
n_steps    = how much experience to collect before updating
batch_size = how to divide that experience during optimization
```

An illustrative rollout might contain 512 transitions divided into batches of
64 samples. The library may make multiple optimization passes over the rollout.
The exact optimizer epochs and loss implementation depend on the
`MaskablePPO` library version and defaults.

The environment also places bounds on work:

```text
max_episode_steps = 128
max_transitions_per_step = 128
```

These limits prevent a training step from running indefinitely while waiting
for possession to return to the controlled team.

## Saved Artifacts

The script saves two files:

```text
models/legends-ppo.zip
  -> trained model data used later for inference

models/legends-ppo.json
  -> human-readable training and evaluation manifest
```

The manifest records information such as policy version, reward definition,
team IDs, seeds, training timesteps, action encoding, and evaluation metrics.
The JSON is metadata; it is not a replacement for the model ZIP.

---

# 19. Evaluation

Training progress alone does not tell us whether the policy is useful. A model
can have decreasing training loss and still make poor basketball decisions.
The script therefore runs a separate evaluation after training.

## What Is Being Compared?

The script compares three versions:

| Version | Policy |
|---|---|
| `heuristic` | baseline |
| `legends_ev` | expected value |
| `legends_ppo` | trained agent |

For each evaluation run, it creates a fresh simulation and lets the selected
side use that policy. The opponent remains the baseline heuristic.

The evaluation uses reserved seeds beginning at:

```python
evaluation_seed = args.seed + 100_000
```

For example, with training seed `0` and 30 runs:

```text
training seed:          0
evaluation seed start: 100000
evaluation run seeds:  100000, 100001, ..., 100029
```

The training and evaluation seed ranges are separated so that evaluation is
not merely measuring the same seeded starts used to train the agent.

For a given run index, the heuristic, EV, and PPO comparisons use the same
starting seed. This helps control variation in initial random conditions.
However, after policies make different choices, they may consume random draws
in different orders, so the complete outcomes are not guaranteed to use
identical random events.

## Metrics

The script calculates:

1. **mean score difference:** controlled team's final score minus the
   opponent's final score, averaged over runs;
2. **win rate:** number of runs where the controlled team finishes with more
   points, divided by the number of runs.

For one run:

```text
controlled team: 102
opponent:         98
score difference: 102 - 98 = +4
win: yes
```

For 30 runs, suppose the score differences add up to `+60`, and the
controlled team wins 18 of them:

```text
mean score difference = +60 / 30 = +2.0 points
win rate = 18 / 30 = 0.60 = 60%
```

These are **illustrative numbers only**, not results from the model artifact.

The actual script returns this shape:

```python
{
    "mean_score_difference": 2.0,
    "win_rate": 0.6,
}
```

## Example Comparison Table

Imagine an evaluation produced the following hypothetical results:

| Policy | Mean score difference | Win rate |
|---|---:|---:|
| Heuristic baseline | +0.4 | 53% |
| Legends EV | +1.1 | 57% |
| Legends PPO | +2.0 | 60% |

This would suggest PPO performed better **in this simulator configuration**.
It would not prove that the PPO policy is better against real NBA teams.

The result could depend on:

- which two teams were selected;
- how accurate their processed attributes are;
- how the simulator handles shots, fouls, rebounds, and time;
- which side the agent controls;
- the number and selection of evaluation seeds;
- the model's training duration and seed.

## Why Multiple Runs?

A single simulation can be misleading. A team may win because of a few
favorable shot outcomes, even if its policy is not generally stronger.

Multiple runs make the comparison less sensitive to one lucky or unlucky
game:

```text
one run:
  low evidence; chance can dominate

30 runs:
  more informative average, but still limited

hundreds or thousands of runs:
  more stable estimate, at greater compute cost
```

Even a large number of simulator runs only reduces random noise within this
model. It does not fix a biased or unrealistic simulator.

## How to Read an Evaluation Result

Suppose PPO has a `60%` win rate while EV has `57%`:

- that is a difference of 3 percentage points;
- it is not automatically statistically significant;
- 30 runs may be too few to distinguish a real improvement from random
  variation;
- confidence intervals or statistical tests would be useful for a research
  claim;
- repeated tuning on the evaluation set can make it stop being a clean
  held-out test.

For a classroom demonstration, treat these results as an engineering
benchmark. A stronger experimental study should run more seeds, report
uncertainty, compare more matchups and keep a final test set untouched.

For the committed model artifact in `backend/models/legends-ppo.json` (`LAL` home vs `BOS` away, `200,000` training timesteps, `30` evaluation runs of `400` transitions across seeds `100000..100029`), the recorded results are:

| Policy | Mean score difference | Win rate |
|---|---:|---:|
| Heuristic baseline (`heuristic-v1`) | `-0.17` | `46.7%` (14 / 30) |
| Legends EV (`legends-ev-v1`) | `+5.57` | `66.7%` (20 / 30) |
| Legends PPO (`legends-ppo-v1`) | `+13.63` | `96.7%` (29 / 30) |

```json
{
  "policy_version": "legends-ppo-v1",
  "controlled_side": "home",
  "training_timesteps": 200000,
  "evaluation_runs": 30,
  "evaluation_iterations": 400
}
```

An advantage in the benchmark means that PPO achieved a better result within the engine itself.

This does not prove superiority against real NBA games.

---

# 20. Match Inference

Legends EV and Legends RL can be selected independently for either team. The
bracket button cycles through heuristic, EV, and RL. The configured
`LEGENDS_MODEL_PATH` is used when provided; otherwise the backend looks for
`backend/models/legends-ppo.zip`. If the ZIP is absent, an RL selection silently
falls back to Legends EV.

When the ZIP is available, the adapter:

1. loads and caches the `MaskablePPO` model via `load_trained_legends_policy()`;
2. generates the 66-feature observation and 13-action mask (`can_shoot_from_position` + teammates + legal moves);
3. calls the model in deterministic mode;
4. translates the discrete action into `ActionDecision`.

If `load_trained_legends_policy()` is called directly with a missing file or
without `sb3-contrib` installed, it raises an explicit error; at the API adapter
boundary (`MatchEngineAdapter`), a missing `.zip` file falls back cleanly to
`LegendsPolicy` (EV).

### Simplified Inference Code

```python
observation = observation_for_state(state)
mask = action_mask(state)

action, _ = model.predict(
    observation,
    action_masks=mask,
    deterministic=True,
)

decision = decision_from_action(state, int(action))
print(decision.action_type)
```

A hypothetical example of the flow:

```text
observation: 66 values
mask: [True, True, True, False, False, True, False, ...]
model: action 7
translation: MOVE EAST
state machine: resolves the move
```

If the model were called without a mask, action 12 could be returned when northwest was an illegal direction. The mask makes that action impossible to select.

---

# 21. Policy Persistence

The simulation records:

- sides controlled by Legends;
- policy version;
- random seed;
- iteration limit;
- completed iterations;
- termination reason.

Versions:

```text
heuristic-v1
legends-ev-v1
legends-ppo-v1
legends-mixed-v1
```

This makes it possible to identify how a match was executed.

---

# 22. Current Limitations

- rebounding and sudden-death overtime are integrated in the production transition runner (`run_simulation`), while the legacy quarter-based `run_match()` demo path keeps simplified missed-shot flips;
- fouls do not have a free-throw flow (`ft_pct` is not yet resolved) or foul-out exclusions;
- bench substitutions and timeouts are not integrated;
- shot probability does not yet model defender contest penalties or blocks (`block_rate` is observed by PPO but not applied in `shot_make_probability`);
- defense and off-ball movement are not controlled by PPO;
- the environment uses simulator simplifications (including placeholder `team_stats` in `MatchEngineAdapter`);
- the benchmark does not replace validation against real NBA matches.

---

# 23. How to Explain It in a Presentation

## Short Version

> A state machine resolves possessions. The policy decides the action. The baseline uses probabilistic heuristics. Legends EV compares the expected values of shooting, passing, and moving. PPO learns an offensive policy by observing state, action, and reward.

## Technical Version

> `MatchRunner` prepares the state, and `StateMachine` resolves each possession. `ActionPolicy` decouples selection from resolution. `LegendsPolicy` calculates expected value while accounting for turnovers and strips. `LegendsPossessionEnv` converts `GameState` into a 66-feature vector and provides 13 masked actions to `MaskablePPO`. The reward is the increase in the controlled team’s point differential.

---

# 24. Frequently Asked Questions

## Does PPO Replace All Heuristics?

No. It replaces only the selection of the offensive action.

Shooting, passing, moving, and their resolution remain in the heuristics.

## Does Legends EV Use AI?

It is an automated rule-based policy that uses expected-value calculations, but it is not a trained network.

## What Is the Difference Between EV and PPO?

- EV uses predefined formulas;
- PPO learns a network through accumulated reward.

## Why Use a Mask?

To prevent the agent from choosing illegal actions.

## How Does the Project Avoid Rewarding Meaningless Actions?

The reward is not `+1` for a pass or move.

It is the change in the controlled team’s point differential.
