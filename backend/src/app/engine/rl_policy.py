"""Inference adapter for trained Legends MaskablePPO models."""

from __future__ import annotations

import random
from functools import lru_cache
from pathlib import Path
from typing import Protocol

import numpy as np

from app.engine.entities import GameState
from app.engine.policies import ActionDecision
from app.engine.rl_features import (
    action_mask,
    decision_from_action,
    observation_for_state,
)


class PredictiveModel(Protocol):
    """Minimal prediction interface required by the inference adapter."""

    def predict(
        self,
        observation: np.ndarray,
        state: tuple[np.ndarray, ...] | None = None,
        episode_start: np.ndarray | None = None,
        deterministic: bool = False,
        action_masks: np.ndarray | None = None,
    ) -> tuple[np.ndarray, tuple[np.ndarray, ...] | None]: ...


class TrainedLegendsPolicy:
    """Choose masked actions from a trained MaskablePPO model."""

    def __init__(self, model: PredictiveModel) -> None:
        self._model = model

    def decide(self, state: GameState, rng: random.Random) -> ActionDecision:
        del rng
        action, _ = self._model.predict(
            observation_for_state(state),
            action_masks=action_mask(state),
            deterministic=True,
        )
        return decision_from_action(state, int(action))


@lru_cache(maxsize=4)
def load_trained_legends_policy(model_path: str) -> TrainedLegendsPolicy:
    """Load and cache a model artifact, surfacing missing paths or packages."""
    path = Path(model_path)
    if not path.is_file():
        raise FileNotFoundError(f"Legends RL model does not exist: {path}")

    from sb3_contrib import MaskablePPO

    return TrainedLegendsPolicy(MaskablePPO.load(str(path)))
