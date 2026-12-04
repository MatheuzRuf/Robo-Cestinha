import random

import numpy as np
import pytest
from app.data_ingestion.schemas import Player, PlayerAttributes, Team, TeamStats
from app.engine.entities import LiveTeam
from app.engine.grid import CourtPosition
from app.engine.match_runner import MatchRunner
from app.engine.policies import LEGENDS_RL_POLICY_VERSION, ActionDecision
from app.engine.rl_environment import LegendsPossessionEnv
from app.engine.rl_features import (
    ACTION_COUNT,
    MOVE_ACTION_START,
    action_mask,
    decision_from_action,
    observation_for_state,
)
from app.engine.rl_policy import TrainedLegendsPolicy


def _runner(seed: int) -> MatchRunner:
    attributes = PlayerAttributes(
        two_pt_pct=0.5,
        three_pt_pct=0.38,
        ft_pct=0.8,
        turnover_rate=0.2,
        foul_rate=0.1,
        rebound_rate=0.2,
        assist_rate=0.3,
        steal_rate=0.1,
        block_rate=0.1,
        stamina=0.7,
        clutch_factor=0.5,
        usage_rate=0.3,
    )
    teams = []
    players = []
    for team_id in ("home", "away"):
        prefix = "h" if team_id == "home" else "a"
        roster = [f"{prefix}{index}" for index in range(5)]
        teams.append(
            Team(
                team_id=team_id,
                name=team_id,
                abbreviation=team_id[:2].upper(),
                roster=roster,
                team_stats=TeamStats(pace=1.0, off_rtg=100.0, def_rtg=100.0),
                season="2025",
            )
        )
        players.extend(
            Player(
                player_id=player_id,
                team_id=team_id,
                name=player_id,
                position="G",
                position5="PG",
                is_starter=True,
                attributes=attributes,
            )
            for player_id in roster
        )

    return MatchRunner(
        LiveTeam.from_team_and_players(teams[0], players),
        LiveTeam.from_team_and_players(teams[1], players),
        seed=seed,
    )


def test_observation_and_action_mask_have_fixed_shapes():
    runner = _runner(7)
    observation = observation_for_state(runner.state)
    mask = action_mask(runner.state)

    assert observation.shape == (66,)
    assert observation.dtype == np.float32
    assert mask.shape == (ACTION_COUNT,)
    assert not mask[0]
    assert mask[1:5].all()
    assert mask[MOVE_ACTION_START:].any()


def test_action_mask_allows_backcourt_shots_in_clutch_or_final_ten_seconds():
    runner = _runner(7)
    state = runner.state
    assert not action_mask(state)[0]
    with pytest.raises(ValueError, match="Invalid Legends RL action"):
        decision_from_action(state, 0)

    state.clock.shot_clock_remaining = 1.5
    assert action_mask(state)[0]

    state.clock.shot_clock_remaining = 24.0
    state.clock.game_clock_remaining = 300.0
    state.clock.quarter = 4
    state.home_team.score = 80
    state.away_team.score = 84
    assert action_mask(state)[0]

    state.clock.game_clock_remaining = 300.1
    assert not action_mask(state)[0]

    state.clock.game_clock_remaining = 300.0
    state.away_team.score = 130
    assert action_mask(state)[0]

    state.clock.game_clock_remaining = 720.0
    state.away_team.score = 130
    assert not action_mask(state)[0]

    state.clock.quarter = 5
    state.clock.game_clock_remaining = 300.0
    assert action_mask(state)[0]

    state.clock.quarter = 3
    state.home_team.score = 80
    state.away_team.score = 84
    state.clock.game_clock_remaining = 10.0
    assert action_mask(state)[0]

    state.clock.game_clock_remaining = 10.1
    assert not action_mask(state)[0]

    state.clock.game_clock_remaining = 720.0
    state.possession_team_id = "away"
    state.defending_team_id = "home"
    state.active_handler_id = "a0"
    assert not action_mask(state)[0]

    state.attacking_team.get_player("a0").court_pos = CourtPosition(6, 3)
    assert action_mask(state)[0]


def test_discrete_actions_map_to_engine_decisions_and_reject_invalid_actions():
    runner = _runner(7)
    handler = runner.state.attacking_team.get_player(runner.state.active_handler_id)
    handler.court_pos = CourtPosition(8, 3)

    assert decision_from_action(runner.state, 0) == ActionDecision("SHOOT")
    assert decision_from_action(runner.state, 1).action_type == "PASS"
    with pytest.raises(ValueError, match="Invalid Legends RL action"):
        decision_from_action(runner.state, ACTION_COUNT)


def test_environment_returns_score_difference_reward_for_made_shot(monkeypatch):
    env = LegendsPossessionEnv(
        _runner,
        max_episode_steps=2,
        max_transitions_per_step=1,
    )
    env.reset(seed=7)
    assert env._runner is not None
    handler = env._runner.state.attacking_team.get_player(
        env._runner.state.active_handler_id
    )
    handler.court_pos = CourtPosition(8, 3)
    monkeypatch.setattr(
        "app.engine.state_machine.resolve_shot",
        lambda shooter, is_team_a, game_state, rng: (True, False, 2),
    )

    _, reward, terminated, truncated, info = env.step(0)

    assert reward == 2.0
    assert terminated is False
    assert truncated is True
    assert info["score_difference"] == 2
    env.close()


def test_environment_penalizes_points_allowed_during_opponent_possession(monkeypatch):
    env = LegendsPossessionEnv(
        _runner,
        max_episode_steps=2,
        max_transitions_per_step=2,
    )
    env.reset(seed=7)
    assert env._runner is not None
    handler = env._runner.state.attacking_team.get_player(
        env._runner.state.active_handler_id
    )
    handler.court_pos = CourtPosition(8, 3)
    monkeypatch.setattr(
        "app.engine.state_machine.resolve_shot",
        lambda shooter, is_team_a, game_state, rng: (False, False, 0),
    )

    def opponent_scores():
        runner = env._runner
        assert runner is not None
        runner.state.away_team.score += 3
        runner.state.flip_possession(rng=runner.rng)

    monkeypatch.setattr(env, "_resolve_baseline_transition", opponent_scores)
    _, reward, _, _, info = env.step(0)

    assert reward == -3.0
    assert info["score_difference"] == -3
    env.close()


def test_trained_policy_passes_legal_mask_and_selects_shoot():
    class FakeModel:
        def __init__(self):
            self.mask: np.ndarray | None = None

        def predict(
            self,
            observation: np.ndarray,
            state: tuple[np.ndarray, ...] | None = None,
            episode_start: np.ndarray | None = None,
            deterministic: bool = False,
            action_masks: np.ndarray | None = None,
        ) -> tuple[np.ndarray, tuple[np.ndarray, ...] | None]:
            self.mask = action_masks
            assert observation.shape == (66,)
            assert deterministic
            return np.asarray(0), None

    runner = _runner(7)
    handler = runner.state.attacking_team.get_player(runner.state.active_handler_id)
    handler.court_pos = CourtPosition(8, 3)
    model = FakeModel()
    decision = TrainedLegendsPolicy(model).decide(runner.state, random.Random(1))

    assert decision == ActionDecision("SHOOT")
    assert model.mask is not None
    assert model.mask[0]


def test_match_runner_reports_rl_policy_version():
    class FakeModel:
        def predict(
            self,
            observation: np.ndarray,
            state: tuple[np.ndarray, ...] | None = None,
            episode_start: np.ndarray | None = None,
            deterministic: bool = False,
            action_masks: np.ndarray | None = None,
        ) -> tuple[np.ndarray, tuple[np.ndarray, ...] | None]:
            assert action_masks is not None
            return np.asarray(np.flatnonzero(action_masks)[0]), None

    runner = _runner(7)
    rl_runner = MatchRunner(
        runner.state.home_team,
        runner.state.away_team,
        seed=7,
        legends_sides=["home"],
        legends_policy=TrainedLegendsPolicy(FakeModel()),
    )

    assert rl_runner.run_simulation(5).policy_version == LEGENDS_RL_POLICY_VERSION
