"""Orquestração de alto nível de uma partida completa."""

from __future__ import annotations

import random
from typing import Literal

from app.engine.entities import GameState, LiveTeam
from app.engine.grid import GRID_HEIGHT, GRID_WIDTH, CourtPosition
from app.engine.policies import (
    HEURISTIC_POLICY_VERSION,
    LEGENDS_MIXED_POLICY_VERSION,
    LEGENDS_POLICY_VERSION,
    LEGENDS_RL_POLICY_VERSION,
    ActionPolicy,
)
from app.engine.schemas import (
    BallState,
    BallTrajectory,
    EngineSimulationResult,
    FinalScore,
    MatchLog,
    PlayerPosition,
    QuarterLog,
    ScoreSnapshot,
    SimulationEvent,
    SimulationFrame,
    TransitionResult,
)
from app.engine.state_machine import StateMachine


class MatchRunner:
    """Prepara o estado e executa os quatro quartos da partida."""

    def __init__(
        self,
        home_team: LiveTeam,
        away_team: LiveTeam,
        seed: int = 42,
        legends_sides: list[Literal["home", "away"]] | None = None,
        legends_policy: ActionPolicy | None = None,
        legends_rl_sides: list[Literal["home", "away"]] | None = None,
    ):
        """Inicializa times, posições e aleatoriedade determinística."""
        selected_sides = legends_sides or []
        if any(side not in ("home", "away") for side in selected_sides):
            raise ValueError("legends_sides must contain only 'home' and/or 'away'")
        if len(set(selected_sides)) != len(selected_sides):
            raise ValueError("legends_sides must not contain duplicates")
        self.legends_sides = [
            side for side in ("home", "away") if side in selected_sides
        ]
        selected_rl_sides = (
            selected_sides if legends_policy is not None and legends_rl_sides is None
            else legends_rl_sides or []
        )
        if any(side not in self.legends_sides for side in selected_rl_sides):
            raise ValueError("legends_rl_sides must be included in legends_sides")
        if len(set(selected_rl_sides)) != len(selected_rl_sides):
            raise ValueError("legends_rl_sides must not contain duplicates")
        self.state = GameState(home_team, away_team)
        self.rng = random.Random(seed)
        legends_team_ids = {
            team.team_id
            for side, team in (("home", home_team), ("away", away_team))
            if side in self.legends_sides
        }
        self.policy_version = HEURISTIC_POLICY_VERSION
        self.legends_policies: dict[str, str] = {
            side: ("legends_rl" if side in selected_rl_sides else "legends_ev")
            for side in self.legends_sides
        }
        if self.legends_sides:
            if not selected_rl_sides:
                self.policy_version = LEGENDS_POLICY_VERSION
            elif len(selected_rl_sides) == len(self.legends_sides):
                self.policy_version = LEGENDS_RL_POLICY_VERSION
            else:
                self.policy_version = LEGENDS_MIXED_POLICY_VERSION
        policy_by_team = {
            team.team_id: legends_policy
            for side, team in (("home", home_team), ("away", away_team))
            if side in selected_rl_sides and legends_policy is not None
        }
        legacy_legends_policy = (
            legends_policy if legends_rl_sides is None else None
        )
        self.fsm = StateMachine(
            self.rng,
            legends_team_ids=legends_team_ids,
            legends_policy=legacy_legends_policy,
            legends_policies_by_team=policy_by_team,
        )

        # Initialize
        self.state.possession_team_id = home_team.team_id
        self.state.defending_team_id = away_team.team_id
        self.state.active_handler_id = home_team.select_ball_handler(self.rng)
        home_team.setup_court_positions(is_team_a=True)
        away_team.setup_court_positions(is_team_a=False)

    def run_match(self) -> MatchLog:
        """Executa os quartos e retorna o log estruturado da partida."""
        quarters = []

        for q in range(1, 5):
            quarter_log = QuarterLog(quarter=q)

            while not self.state.clock.is_quarter_ended():
                possession = self.fsm.resolve_possession(self.state)
                quarter_log.possessions.append(possession)
                self.state.possession_count += 1

                # Toda posse também atualiza o tempo em quadra e a fadiga.
                self.state.tick_players_on_court(possession.duration_s)

            quarter_log.score_home = self.state.home_team.score
            quarter_log.score_away = self.state.away_team.score
            quarters.append(quarter_log)

            # Entre quartos, reiniciamos tempo e faltas coletivas.
            if q < 4:
                self.state.clock.start_next_period(is_overtime=False)
                self.state.home_team.reset_quarter_fouls()
                self.state.away_team.reset_quarter_fouls()

        return MatchLog(
            match_id=f"{self.state.home_team.team_id}_vs_{self.state.away_team.team_id}",
            home_team=self.state.home_team.team_id,
            away_team=self.state.away_team.team_id,
            winner=self.state.home_team.team_id
            if self.state.home_team.score > self.state.away_team.score
            else self.state.away_team.team_id,
            final_score=FinalScore(
                home=self.state.home_team.score, away=self.state.away_team.score
            ),
            quarters=quarters,
        )

    def run_simulation(self, max_iterations: int) -> EngineSimulationResult:
        """Run a bounded, transition-based simulation and return its frames.

        Iterations is the sole end condition: exactly ``max_iterations``
        transitions run, then a tied score is resolved through overtime until
        one team scores. One frame is captured before the first transition and
        again after every transition.

        Args:
            max_iterations: Number of normal-play transitions to run.

        Returns:
            The ordered frames, events, and final score/winner.
        """

        frames: list[SimulationFrame] = []
        events: list[SimulationEvent] = []
        sequence = 0

        def capture(
            iteration: int,
            trajectory: BallTrajectory | None = None,
            phase: str | None = None,
        ) -> None:
            frames.append(self._capture_frame(iteration, trajectory, phase))

        def emit(
            iteration: int,
            event_type: str,
            team_id: str | None,
            player_id: str | None,
            target_player_id: str | None,
            data: dict,
        ) -> None:
            nonlocal sequence
            sequence += 1
            events.append(
                SimulationEvent(
                    sequence=sequence,
                    iteration=iteration,
                    type=event_type,
                    team_id=team_id,
                    player_id=player_id,
                    target_player_id=target_player_id,
                    data=data,
                )
            )

        capture(0)
        emit(0, "game_started", self.state.home_team.team_id, None, None, {})

        completed = 0
        overtime_iterations = 0
        for _ in range(max_iterations):
            if self._refill_clock():
                self._reset_for_new_period(completed + 1, emit)
            transition = self.fsm.resolve_next_transition(self.state)
            completed += 1
            capture(completed, transition.trajectory, transition.phase)
            self._append_transition_events(transition, completed, emit)

        termination_reason = "iteration_limit"
        if self.state.home_team.score == self.state.away_team.score:
            termination_reason = "overtime_score"
            emit(completed, "overtime_started", None, None, None, {})
            while self.state.home_team.score == self.state.away_team.score:
                if self._refill_clock():
                    self._reset_for_new_period(completed + 1, emit)
                transition = self.fsm.resolve_next_transition(self.state)
                completed += 1
                overtime_iterations += 1
                capture(completed, transition.trajectory, transition.phase)
                self._append_transition_events(transition, completed, emit)

        winner_team_id = (
            self.state.home_team.team_id
            if self.state.home_team.score > self.state.away_team.score
            else self.state.away_team.team_id
        )
        emit(
            completed,
            "game_finished",
            winner_team_id,
            None,
            None,
            {"winnerTeamId": winner_team_id},
        )

        return EngineSimulationResult(
            frames=frames,
            events=events,
            iterations_completed=completed,
            overtime_iterations=overtime_iterations,
            home_score=self.state.home_team.score,
            away_score=self.state.away_team.score,
            winner_team_id=winner_team_id,
            termination_reason=termination_reason,
            legends_sides=self.legends_sides,
            legends_policies=self.legends_policies,
            policy_version=self.policy_version,
        )

    def _refill_clock(self) -> bool:
        """Keep game time plentiful so only the shot clock drives turnovers.

        Returns:
            True when a new period was started (players should be reset).
        """
        if self.state.clock.game_clock_remaining < 60.0:
            self.state.clock.start_next_period(is_overtime=False)
            return True
        return False

    def _reset_for_new_period(self, iteration: int, emit) -> None:
        """Reposition both teams at the tip-off slots for a fresh period.

        Mirrors the tip-off setup (D1b): possession is kept and a fresh handler
        is selected for the team in possession; no inbound pass is needed.
        """
        state = self.state
        if state.pending_kickoff or state.awaiting_inbound:
            return
        state.home_team.setup_court_positions(is_team_a=True)
        state.away_team.setup_court_positions(is_team_a=False)
        state.active_handler_id = state.attacking_team.select_ball_handler(self.rng)
        state.last_passer_id = None
        state.clock.reset_for_new_possession(is_offensive_rebound=False)
        emit(
            iteration,
            "kickoff",
            state.possession_team_id,
            state.active_handler_id,
            None,
            {
                "reason": "quarter_start",
                "hoopSide": "left" if state.is_attacking_team_home() else "right",
            },
        )

    def _capture_frame(
        self,
        iteration: int,
        trajectory: BallTrajectory | None = None,
        phase: str | None = None,
    ) -> SimulationFrame:
        """Build a dense frame snapshot for the current game state."""
        state = self.state
        players: list[PlayerPosition] = []
        for team in (state.home_team, state.away_team):
            for player in team.get_on_court_players():
                players.append(
                    PlayerPosition(
                        player_id=player.player_id,
                        x=player.court_pos.x,
                        y=player.court_pos.y,
                        stamina=round(player.current_stamina, 3),
                    )
                )

        holder = state.active_handler_id
        if holder and holder in state.home_team.players:
            ball_position = state.home_team.get_player(holder).court_pos
        elif holder and holder in state.away_team.players:
            ball_position = state.away_team.get_player(holder).court_pos
        else:
            holder = None
            ball_position = CourtPosition(GRID_WIDTH // 2, GRID_HEIGHT // 2)

        return SimulationFrame(
            iteration=iteration,
            player_with_ball_id=holder,
            players=players,
            ball=BallState(x=ball_position.x, y=ball_position.y, trajectory=trajectory),
            score=ScoreSnapshot(home=state.home_team.score, away=state.away_team.score),
            possession_team_id=state.possession_team_id,
            phase=phase,
        )

    def _append_transition_events(
        self, transition: TransitionResult, iteration: int, emit
    ) -> None:
        """Emit semantic events for one resolved transition."""
        action_type = transition.action_type
        hoop_side = (
            "left"
            if transition.possession_team_id == self.state.home_team.team_id
            else "right"
        )
        if action_type == "kickoff":
            emit(
                iteration,
                "kickoff",
                transition.possession_team_id,
                transition.player_id,
                None,
                {"reason": "score", "hoopSide": hoop_side},
            )
            return
        if action_type == "inbound":
            if transition.outcome == "turnover":
                emit(
                    iteration,
                    "turnover",
                    transition.acting_team_id,
                    transition.player_id,
                    transition.defender_id,
                    {},
                )
                if transition.defender_id is not None:
                    emit(
                        iteration,
                        "pass_intercepted",
                        transition.acting_team_id,
                        transition.player_id,
                        transition.defender_id,
                        {},
                    )
                emit(
                    iteration,
                    "possession_changed",
                    transition.possession_team_id,
                    None,
                    None,
                    {"previousTeamId": transition.acting_team_id},
                )
            else:
                emit(
                    iteration,
                    "inbound_pass",
                    transition.acting_team_id,
                    transition.player_id,
                    transition.target_player_id,
                    {},
                )
            return
        if transition.outcome == "turnover":
            emit(
                iteration,
                "turnover",
                transition.acting_team_id,
                transition.player_id,
                transition.defender_id,
                {},
            )
            if action_type == "pass":
                emit(
                    iteration,
                    "pass_intercepted",
                    transition.acting_team_id,
                    transition.player_id,
                    transition.defender_id,
                    {},
                )
            emit(
                iteration,
                "possession_changed",
                transition.possession_team_id,
                None,
                None,
                {"previousTeamId": transition.acting_team_id},
            )
            return

        if action_type == "pass":
            emit(
                iteration,
                "pass_completed",
                transition.acting_team_id,
                transition.player_id,
                transition.target_player_id,
                {},
            )
        elif action_type == "move" and transition.outcome == "foul":
            emit(
                iteration,
                "foul",
                transition.acting_team_id,
                transition.player_id,
                transition.defender_id,
                {},
            )
        elif action_type == "shoot":
            emit(
                iteration,
                "shot_attempted",
                transition.acting_team_id,
                transition.player_id,
                None,
                {"shotValue": transition.shot_value},
            )
            if transition.scored:
                emit(
                    iteration,
                    "shot_made",
                    transition.acting_team_id,
                    transition.player_id,
                    transition.assist_player_id,
                    {
                        "pointsScored": transition.points,
                        "scoreAfter": {
                            "home": transition.score_home,
                            "away": transition.score_away,
                        },
                    },
                )
            else:
                emit(
                    iteration,
                    "shot_missed",
                    transition.acting_team_id,
                    transition.player_id,
                    None,
                    {"shotValue": transition.shot_value},
                )
                emit(
                    iteration,
                    "rebound",
                    transition.possession_team_id,
                    transition.rebounder_id,
                    None,
                    {
                        "reboundType": (
                            "offensive"
                            if transition.is_offensive_rebound
                            else "defensive"
                        )
                    },
                )
            if transition.possession_changed:
                emit(
                    iteration,
                    "possession_changed",
                    transition.possession_team_id,
                    None,
                    None,
                    {"previousTeamId": transition.acting_team_id},
                )
