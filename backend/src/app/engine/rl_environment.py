"""Gymnasium environment for offline, possession-aware Legends training."""

from __future__ import annotations

from collections.abc import Callable
from typing import ClassVar, Literal

import gymnasium as gym
import numpy as np
from gymnasium import spaces

from app.engine.match_runner import MatchRunner
from app.engine.policies import ActionDecision
from app.engine.rl_features import (
    ACTION_COUNT,
    action_mask,
    decision_from_action,
    observation_for_state,
)


class LegendsPossessionEnv(gym.Env[np.ndarray, np.int64]):
    """Train one team's offense while the opposing side uses baseline heuristics."""

    metadata: ClassVar[dict[str, list[str]]] = {"render_modes": []}

    def __init__(
        self,
        runner_factory: Callable[[int], MatchRunner],
        controlled_side: Literal["home", "away"] = "home",
        max_episode_steps: int = 128,
        max_transitions_per_step: int = 128,
    ) -> None:
        super().__init__()
        if max_episode_steps < 1 or max_transitions_per_step < 1:
            raise ValueError("Episode and transition limits must be positive")

        self._runner_factory = runner_factory
        self._controlled_side = controlled_side
        self._max_episode_steps = max_episode_steps
        self._max_transitions_per_step = max_transitions_per_step
        self._runner: MatchRunner | None = None
        self._controlled_team_id: str | None = None
        self._episode_steps = 0
        self.action_space = spaces.Discrete(ACTION_COUNT)
        self.observation_space = spaces.Box(
            low=-10.0, high=10.0, shape=(66,), dtype=np.float32
        )

    def reset(
        self,
        *,
        seed: int | None = None,
        options: dict | None = None,
    ) -> tuple[np.ndarray, dict]:
        super().reset(seed=seed)
        if options:
            raise ValueError("LegendsPossessionEnv does not support reset options")
        runner_seed = int(self.np_random.integers(0, 2**31)) if seed is None else seed
        self._runner = self._runner_factory(runner_seed)
        self._controlled_team_id = (
            self._runner.state.home_team.team_id
            if self._controlled_side == "home"
            else self._runner.state.away_team.team_id
        )
        self._episode_steps = 0

        transitions = 0
        while (
            self._runner.state.possession_team_id != self._controlled_team_id
            or self._runner.state.pending_kickoff
            or self._runner.state.awaiting_inbound
        ) and (
            transitions < self._max_transitions_per_step
            or self._runner.state.pending_kickoff
            or self._runner.state.awaiting_inbound
        ):
            self._resolve_baseline_transition()
            transitions += 1
        if (
            self._runner.state.possession_team_id != self._controlled_team_id
            or self._runner.state.pending_kickoff
            or self._runner.state.awaiting_inbound
        ):
            raise RuntimeError("Could not reach the controlled team's first possession")

        return observation_for_state(self._runner.state), {
            "warmup_transitions": transitions
        }

    def action_masks(self) -> np.ndarray:
        """Return the legal-action mask expected by MaskablePPO."""
        if self._runner is None:
            raise RuntimeError("Call reset before requesting an action mask")
        return action_mask(self._runner.state)

    def step(
        self, action: int | np.int64
    ) -> tuple[np.ndarray, float, bool, bool, dict]:
        if self._runner is None or self._controlled_team_id is None:
            raise RuntimeError("Call reset before stepping the environment")
        if self._runner.state.possession_team_id != self._controlled_team_id:
            raise RuntimeError("The controlled team must have possession before step")

        selected_action = int(action)
        decision = decision_from_action(self._runner.state, selected_action)
        previous_difference = self._score_difference()
        self._resolve_transition(decision)
        transitions = 1

        state = self._runner.state
        while (
            state.possession_team_id != self._controlled_team_id
            or state.pending_kickoff
            or state.awaiting_inbound
        ) and (
            transitions < self._max_transitions_per_step
            or state.pending_kickoff
            or state.awaiting_inbound
        ):
            self._resolve_baseline_transition()
            transitions += 1

        self._episode_steps += 1
        reward = float(self._score_difference() - previous_difference)
        truncated = (
            self._episode_steps >= self._max_episode_steps
            or transitions >= self._max_transitions_per_step
        )
        info = {
            "score_difference": self._score_difference(),
            "transitions": transitions,
            "action": selected_action,
        }
        return (
            observation_for_state(self._runner.state),
            reward,
            False,
            truncated,
            info,
        )

    def _resolve_baseline_transition(self) -> None:
        self._resolve_transition()

    def _resolve_transition(self, decision: ActionDecision | None = None) -> None:
        if self._runner is None:
            raise RuntimeError("Call reset before stepping the environment")
        self._runner._refill_clock()
        self._runner.fsm.resolve_next_transition(self._runner.state, decision=decision)

    def _score_difference(self) -> int:
        if self._runner is None or self._controlled_team_id is None:
            raise RuntimeError("Call reset before reading the score")
        own_score = (
            self._runner.state.home_team.score
            if self._controlled_side == "home"
            else self._runner.state.away_team.score
        )
        other_score = (
            self._runner.state.away_team.score
            if self._controlled_side == "home"
            else self._runner.state.home_team.score
        )
        return own_score - other_score
