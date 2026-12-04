"""Shared observation and action encoding for the Legends RL agent."""

from __future__ import annotations

import numpy as np

from app.engine.clock import (
    BACKCOURT_SHOT_FINAL_GAME_SECONDS,
    DESPERATION_CLOCK_THRESHOLD_SECONDS,
    is_clutch_time,
)
from app.engine.entities import GameState
from app.engine.grid import GRID_HEIGHT, GRID_WIDTH, Direction
from app.engine.heuristics import legal_move_directions
from app.engine.policies import ActionDecision

PASS_ACTION_START = 1
MOVE_ACTION_START = 5
ACTION_COUNT = 13
MOVE_DIRECTIONS = (
    Direction.N,
    Direction.NE,
    Direction.E,
    Direction.SE,
    Direction.S,
    Direction.SW,
    Direction.W,
    Direction.NW,
)


def action_mask(state: GameState) -> np.ndarray:
    """Return valid action ids for the current ball handler."""
    mask = np.zeros(ACTION_COUNT, dtype=np.bool_)

    handler = state.attacking_team.get_player(state.active_handler_id)
    is_attacking_home = state.is_attacking_team_home()
    midcourt_x = GRID_WIDTH // 2
    is_in_backcourt = (
        handler.court_pos.x < midcourt_x
        if is_attacking_home
        else handler.court_pos.x > midcourt_x
    )
    is_clock_expiring = (
        state.clock.shot_clock_remaining <= DESPERATION_CLOCK_THRESHOLD_SECONDS
        or state.clock.game_clock_remaining <= BACKCOURT_SHOT_FINAL_GAME_SECONDS
    )
    mask[0] = (
        not is_in_backcourt
        or is_clock_expiring
        or is_clutch_time(
            state.clock.quarter,
            state.clock.game_clock_remaining,
        )
    )

    teammates = [
        player
        for player in state.attacking_team.get_on_court_players()
        if player.player_id != handler.player_id
    ]
    mask[PASS_ACTION_START : PASS_ACTION_START + min(4, len(teammates))] = True

    legal_directions = set(legal_move_directions(state, handler))
    for index, direction in enumerate(MOVE_DIRECTIONS):
        mask[MOVE_ACTION_START + index] = direction in legal_directions

    return mask


def decision_from_action(state: GameState, action: int) -> ActionDecision:
    """Translate a masked discrete action into an engine decision."""
    if not 0 <= action < ACTION_COUNT or not action_mask(state)[action]:
        raise ValueError(f"Invalid Legends RL action: {action}")
    if action == 0:
        return ActionDecision("SHOOT")
    if action < MOVE_ACTION_START:
        teammates = [
            player
            for player in state.attacking_team.get_on_court_players()
            if player.player_id != state.active_handler_id
        ]
        return ActionDecision(
            "PASS", target_player=teammates[action - PASS_ACTION_START]
        )

    direction = MOVE_DIRECTIONS[action - MOVE_ACTION_START]
    return ActionDecision("MOVE", direction=direction)


def observation_for_state(state: GameState) -> np.ndarray:
    """Encode score, clock, and player attributes into a stable 66-value vector."""
    attacking_team = state.attacking_team
    defending_team = state.defending_team
    handler = attacking_team.get_player(state.active_handler_id)
    attacking_home = state.is_attacking_team_home()

    def player_features(player) -> list[float]:
        x = player.court_pos.x / float(GRID_WIDTH - 1)
        if not attacking_home:
            x = 1.0 - x
        attributes = player.attributes
        return [
            x,
            player.court_pos.y / float(GRID_HEIGHT - 1),
            attributes.two_pt_pct,
            attributes.three_pt_pct,
            attributes.turnover_rate,
            player.current_stamina,
            attributes.usage_rate,
        ]

    score_difference = attacking_team.score - defending_team.score
    features = [
        state.clock.shot_clock_remaining / 24.0,
        state.clock.game_clock_remaining / max(1.0, state.clock.quarter_duration_s),
        state.clock.quarter / 4.0,
        attacking_team.score / 100.0,
        defending_team.score / 100.0,
        score_difference / 100.0,
        *player_features(handler),
    ]

    teammates = [
        player
        for player in attacking_team.get_on_court_players()
        if player.player_id != handler.player_id
    ]
    features.extend(value for player in teammates for value in player_features(player))

    for defender in defending_team.get_on_court_players():
        defender_features = player_features(defender)
        features.extend(
            [
                defender_features[0],
                defender_features[1],
                defender.attributes.steal_rate,
                defender.attributes.block_rate,
                defender.attributes.foul_rate,
            ]
        )

    return np.asarray(features, dtype=np.float32)
