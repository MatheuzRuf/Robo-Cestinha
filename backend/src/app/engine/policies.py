"""Action-selection policies for the simulation engine."""

from __future__ import annotations

import random
from dataclasses import dataclass
from typing import Protocol

from app.engine.clock import DESPERATION_CLOCK_THRESHOLD_SECONDS
from app.engine.entities import GameState, LivePlayer
from app.engine.grid import (
    DIRECTION_VECTORS,
    CourtPosition,
    Direction,
)
from app.engine.heuristics import (
    can_shoot_from_position,
    decide_handler_action,
    decide_move_direction,
    estimate_move_strip_probability,
    estimate_pass_turnover_probability,
    expected_shot_points,
    legal_move_directions,
    resolve_pass_teammate,
)

HEURISTIC_POLICY_VERSION = "heuristic-v1"
LEGENDS_POLICY_VERSION = "legends-ev-v1"
LEGENDS_RL_POLICY_VERSION = "legends-ppo-v1"
LEGENDS_MIXED_POLICY_VERSION = "legends-mixed-v1"


@dataclass(frozen=True)
class ActionDecision:
    """A selected action and any target needed to execute it."""

    action_type: str
    target_player: LivePlayer | None = None
    direction: Direction | None = None


class ActionPolicy(Protocol):
    """Contract implemented by each engine action-selection policy."""

    def decide(self, state: GameState, rng: random.Random) -> ActionDecision:
        """Choose the action and any target needed to execute it."""


class HeuristicPolicy:
    """Select actions using the existing baseline heuristics."""

    def decide(self, state: GameState, rng: random.Random) -> ActionDecision:
        """Choose one action and resolve its optional target with legacy rules."""
        action_type = decide_handler_action(state, rng)
        if action_type == "PASS":
            return ActionDecision(
                action_type,
                target_player=resolve_pass_teammate(
                    state.attacking_team,
                    state.active_handler_id,
                    rng,
                    attacking_team_is_a=state.is_attacking_team_home(),
                ),
            )
        if action_type == "MOVE":
            handler = state.attacking_team.get_player(state.active_handler_id)
            return ActionDecision(
                action_type,
                direction=decide_move_direction(state, handler, rng),
            )
        return ActionDecision(action_type)


class LegendsPolicy:
    """Choose actions by comparing expected value within current engine rules."""

    def decide(self, state: GameState, rng: random.Random) -> ActionDecision:
        """Choose the action with the highest estimated possession value."""
        team = state.attacking_team
        handler = team.get_player(state.active_handler_id)
        if (
            state.clock.shot_clock_remaining
            <= DESPERATION_CLOCK_THRESHOLD_SECONDS
        ):
            return ActionDecision("SHOOT")

        candidates: list[tuple[float, ActionDecision]] = []
        if can_shoot_from_position(state, handler.court_pos):
            candidates.append(
                (expected_shot_points(handler, state), ActionDecision("SHOOT"))
            )

        teammates = [
            player
            for player in team.get_on_court_players()
            if player.player_id != handler.player_id
        ]
        if teammates:
            receiver = max(
                teammates,
                key=lambda player: expected_shot_points(player, state),
            )
            turnover_probability = estimate_pass_turnover_probability(
                handler, state.defending_team
            )
            pass_value = (1.0 - turnover_probability) * expected_shot_points(
                receiver, state
            )
            candidates.append(
                (
                    pass_value,
                    ActionDecision("PASS", target_player=receiver),
                )
            )

        directions = legal_move_directions(state, handler)
        if directions:
            direction_values = []
            for direction in directions:
                dx, dy = DIRECTION_VECTORS[direction]
                moved_position = CourtPosition(
                    handler.court_pos.x + dx,
                    handler.court_pos.y + dy,
                )
                shot_value = expected_shot_points(handler, state, moved_position)
                direction_values.append((shot_value, direction))

            best_value = max(value for value, _ in direction_values)
            best_directions = [
                direction
                for value, direction in direction_values
                if value == best_value
            ]
            direction = rng.choice(best_directions)
            turnover_probability = estimate_move_strip_probability(
                handler, state.defending_team
            )
            move_value = (1.0 - turnover_probability) * best_value
            candidates.append((move_value, ActionDecision("MOVE", direction=direction)))

        best_score = max(score for score, _ in candidates)
        best_decisions = [
            decision for score, decision in candidates if score == best_score
        ]
        if len(best_decisions) == 1:
            return best_decisions[0]
        return rng.choice(best_decisions)
