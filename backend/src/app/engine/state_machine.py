"""Máquina de estados que conduz cada posse de bola."""

from __future__ import annotations

import random

from app.engine.entities import GameState
from app.engine.grid import get_target_rim
from app.engine.heuristics import (
    resolve_inbound_receiver,
    resolve_move_outcome,
    resolve_pass_outcome,
    resolve_rebound,
    resolve_shot,
)
from app.engine.movement import reposition_players
from app.engine.policies import (
    ActionDecision,
    ActionPolicy,
    HeuristicPolicy,
    LegendsPolicy,
)
from app.engine.schemas import (
    ActionLog,
    BallTrajectory,
    PossessionLog,
    TransitionResult,
)


class StateMachine:
    """Converte decisões heurísticas em ações e mudanças de estado."""

    def __init__(
        self,
        rng: random.Random,
        legends_team_ids: set[str] | None = None,
        legends_policy: ActionPolicy | None = None,
        legends_policies_by_team: dict[str, ActionPolicy] | None = None,
    ):
        """Cria a máquina usando o gerador aleatório compartilhado."""
        self.rng = rng
        self.legends_team_ids = legends_team_ids or set()
        self.heuristic_policy = HeuristicPolicy()
        self.legends_policy = legends_policy or LegendsPolicy()
        self.legends_policies_by_team = legends_policies_by_team or {}

    def _decide_action(
        self, state: GameState, override: ActionDecision | None = None
    ) -> ActionDecision:
        """Select the configured policy for the current attacking team."""
        if override is not None:
            return override
        policy: ActionPolicy = (
            self.legends_policies_by_team.get(
                state.attacking_team.team_id,
                self.legends_policy
                if state.attacking_team.team_id in self.legends_team_ids
                else self.heuristic_policy,
            )
        )
        return policy.decide(state, self.rng)

    def resolve_possession(self, state: GameState) -> PossessionLog:
        """Executa uma posse até cesta, perda, violação ou fim do quarto."""
        possession_id = state.possession_count
        team = state.possession_team_id
        actions = []
        points = 0
        outcome = "continue"

        # A posse começa com um condutor; passes podem trocar esse jogador.
        if not state.active_handler_id:
            state.active_handler_id = state.attacking_team.select_ball_handler(self.rng)

        # Ações curtas consomem o relógio até produzirem um resultado final.
        while outcome == "continue":
            # Pós-cesta, duas transições consecutivas resolvem a reorganização.
            if state.pending_kickoff:
                reset = self._resolve_kickoff_reset(state)
                actions.append(
                    ActionLog(
                        type="kickoff",
                        player=reset.player_id,
                        result="kickoff",
                        duration_s=reset.duration_s,
                    )
                )
                if state.clock.is_quarter_ended():
                    outcome = "quarter_end"
                continue

            if state.awaiting_inbound:
                inbound = self._resolve_inbound_pass(state)
                action = ActionLog(
                    type="inbound_pass",
                    player=inbound.player_id,
                    target_player=inbound.target_player_id,
                    result=inbound.outcome,
                    duration_s=inbound.duration_s,
                )
                if inbound.outcome == "turnover":
                    action.player = inbound.defender_id
                    outcome = "turnover"
                actions.append(action)
                if state.clock.is_quarter_ended():
                    outcome = "quarter_end"
                continue

            handler = state.attacking_team.get_player(state.active_handler_id)
            decision = self._decide_action(state)
            action_type = decision.action_type
            action_log = ActionLog(type=action_type, player=handler.player_id)

            if action_type == "PASS":
                receiver = decision.target_player
                if receiver is None:
                    raise RuntimeError("PASS decision must include a receiver")
                success, stealer = resolve_pass_outcome(
                    handler, receiver, state.defending_team, self.rng
                )

                action_log.target_player = receiver.player_id
                action_log.duration_s = 1.5

                if success:
                    action_log.result = "success"
                    state.active_handler_id = receiver.player_id
                    state.last_passer_id = handler.player_id
                else:
                    # A interceptação encerra a posse e inverte o ataque.
                    action_log.result = "intercepted"
                    action_log.player = stealer.player_id
                    outcome = "turnover"
                    state.flip_possession(new_handler_id=stealer.player_id)

            elif action_type == "MOVE":
                direction = decision.direction
                if direction is None:
                    raise RuntimeError("MOVE decision must include a direction")
                outcome_type, intercepter = resolve_move_outcome(
                    handler, state.defending_team, direction, self.rng
                )

                action_log.direction = direction.value
                action_log.duration_s = 2.0

                if outcome_type == "SUCCESS":
                    action_log.result = "success"
                    handler.court_pos = handler.court_pos.move(direction)
                elif outcome_type == "STRIPPED":
                    action_log.result = "stripped"
                    action_log.player = intercepter.player_id
                    outcome = "turnover"
                    state.flip_possession(new_handler_id=intercepter.player_id)
                else:
                    # Falta sofrida e retenção não encerram a posse nesta fase.
                    action_log.result = outcome_type
                    # Simple handling: clock keeps ticking, possession continues

            elif action_type == "SHOOT":
                is_made, is_three, pts = resolve_shot(
                    handler, state.is_attacking_team_home(), state, self.rng
                )
                action_log.shot_type = "3pt" if is_three else "2pt"
                action_log.result = "made" if is_made else "missed"
                action_log.points = pts
                points = pts

                if is_made:
                    outcome = "made"
                    if state.is_attacking_team_home():
                        state.home_team.score += pts
                    else:
                        state.away_team.score += pts
                    state.flip_possession(rng=self.rng, pick_handler=False)
                    state.pending_kickoff = True
                else:
                    outcome = "missed"
                    # O rebote ainda é simplificado: por enquanto a posse troca.
                    state.flip_possession(rng=self.rng)

            # O relógio pode encerrar a posse mesmo depois da ação escolhida.
            elapsed, violation = state.clock.tick(action_log.duration_s)
            action_log.duration_s = elapsed

            if violation:
                action_log.type = "shot_clock_violation"
                outcome = "turnover"
                state.flip_possession(rng=self.rng)

            if not state.pending_kickoff:
                reposition_players(state, self.rng)
            actions.append(action_log)
            if state.clock.is_quarter_ended():
                outcome = "quarter_end"

        return PossessionLog(
            possession_id=possession_id,
            team=team,
            actions=actions,
            outcome=outcome,
            points=points,
            duration_s=sum(a.duration_s for a in actions),
        )

    def resolve_next_transition(
        self, state: GameState, decision: ActionDecision | None = None
    ) -> TransitionResult:
        """Resolve exactly one atomic action and return its observable result.

        Unlike :meth:`resolve_possession`, this runs a single PASS, MOVE, or
        SHOOT action and returns, so a caller can capture one frame per
        transition.

        Args:
            state: Shared game state to resolve and mutate.
            decision: Optional external action for training or policy evaluation.

        Returns:
            The resolved transition, including the effect on the score and
            possession.
        """

        if state.pending_kickoff:
            return self._resolve_kickoff_reset(state)

        if state.awaiting_inbound:
            return self._resolve_inbound_pass(state)

        if not state.active_handler_id:
            state.active_handler_id = state.attacking_team.select_ball_handler(self.rng)

        handler = state.attacking_team.get_player(state.active_handler_id)
        acting_team_id = state.possession_team_id
        selected_decision = self._decide_action(state, decision)
        action_type = selected_decision.action_type
        outcome = "continue"
        points = 0
        shot_value = None
        is_three = False
        target_player_id = None
        trajectory = None
        duration_s = 2.0
        possession_intact = True
        rebounder_id = None
        is_offensive_rebound = False
        assist_player_id = None
        defender_id = None

        if action_type == "PASS":
            receiver = selected_decision.target_player
            if receiver is None:
                raise RuntimeError("PASS decision must include a receiver")
            success, stealer = resolve_pass_outcome(
                handler, receiver, state.defending_team, self.rng
            )
            duration_s = 1.5
            target_player_id = receiver.player_id
            intended_to_position = None
            intended_to_player_id = None
            if not success and stealer is not None:
                # Trajetória interceptada aponta para o interceptador, preservando o alvo original.
                to_position = stealer.court_pos.to_tuple()
                to_player_id = stealer.player_id
                target_player_id = stealer.player_id
                intended_to_position = receiver.court_pos.to_tuple()
                intended_to_player_id = receiver.player_id
            else:
                to_position = receiver.court_pos.to_tuple()
                to_player_id = receiver.player_id
            trajectory = BallTrajectory(
                type="pass",
                from_position=handler.court_pos.to_tuple(),
                to_position=to_position,
                from_player_id=handler.player_id,
                to_player_id=to_player_id,
                intended_to_position=intended_to_position,
                intended_to_player_id=intended_to_player_id,
            )
            if success:
                state.active_handler_id = receiver.player_id
                state.last_passer_id = handler.player_id
                outcome = "success"
            else:
                defender_id = stealer.player_id if stealer is not None else None
                state.flip_possession(new_handler_id=stealer.player_id)
                outcome = "turnover"
                possession_intact = False
        elif action_type == "MOVE":
            direction = selected_decision.direction
            if direction is None:
                raise RuntimeError("MOVE decision must include a direction")
            outcome_type, intercepter = resolve_move_outcome(
                handler, state.defending_team, direction, self.rng
            )
            duration_s = 2.0
            if outcome_type == "SUCCESS":
                handler.court_pos = handler.court_pos.move(direction)
                outcome = "success"
            elif outcome_type == "STRIPPED":
                defender_id = intercepter.player_id if intercepter is not None else None
                state.flip_possession(new_handler_id=intercepter.player_id)
                outcome = "turnover"
                possession_intact = False
            elif outcome_type == "FOUL_DRAWN":
                defender_id = intercepter.player_id if intercepter is not None else None
                outcome = "foul"
            else:
                outcome = "holds"
        elif action_type == "SHOOT":
            is_made, is_three, pts = resolve_shot(
                handler, state.is_attacking_team_home(), state, self.rng
            )
            duration_s = 1.2
            shot_value = 3 if is_three else 2
            points = pts
            outcome = "made" if is_made else "missed"
            rim = get_target_rim(state.is_attacking_team_home())
            trajectory = BallTrajectory(
                type="shot",
                from_position=handler.court_pos.to_tuple(),
                to_position=rim,
                from_player_id=handler.player_id,
                to_player_id=None,
            )
            if is_made:
                assist_player_id = (
                    state.last_passer_id
                    if state.last_passer_id
                    and state.last_passer_id != handler.player_id
                    else None
                )
                if state.is_attacking_team_home():
                    state.home_team.score += pts
                else:
                    state.away_team.score += pts
                state.flip_possession(rng=self.rng, pick_handler=False)
                state.pending_kickoff = True
                possession_intact = False
            else:
                rebounder, is_offensive = resolve_rebound(state, self.rng)
                rebounder_id = rebounder.player_id
                is_offensive_rebound = is_offensive
                if is_offensive:
                    # Offensive rebounds keep the attacking possession alive.
                    state.active_handler_id = rebounder.player_id
                    state.last_passer_id = None
                    state.clock.reset_for_new_possession(is_offensive_rebound=True)
                    possession_intact = True
                else:
                    state.flip_possession(new_handler_id=rebounder.player_id)
                    possession_intact = False

        elapsed, violation = state.clock.tick(duration_s)
        if violation and possession_intact:
            state.flip_possession(rng=self.rng)
            outcome = "turnover"
            possession_intact = False

        state.tick_players_on_court(
            elapsed, active_player_id=handler.player_id, active_multiplier=1.35
        )
        # Após cesta o punho da bola é definido pela reposição; a formação
        # (com condutor válido) é aplicada na transição seguinte.
        if not state.pending_kickoff:
            reposition_players(state, self.rng)

        return TransitionResult(
            action_type=action_type.lower(),
            outcome=outcome,
            player_id=handler.player_id,
            target_player_id=target_player_id,
            acting_team_id=acting_team_id,
            possession_team_id=state.possession_team_id,
            turnover=outcome == "turnover",
            scored=outcome == "made",
            points=points,
            shot_value=shot_value,
            is_three=is_three,
            possession_changed=state.possession_team_id != acting_team_id,
            score_home=state.home_team.score,
            score_away=state.away_team.score,
            trajectory=trajectory,
            rebounder_id=rebounder_id,
            is_offensive_rebound=is_offensive_rebound,
            assist_player_id=assist_player_id,
            defender_id=defender_id,
            duration_s=elapsed,
        )

    def _resolve_kickoff_reset(self, state: GameState) -> TransitionResult:
        """Primeira das duas transições de reposição (D5): reorganiza os times
        na formação de fundo e coloca a bola no repositor determinístico.

        Esta transição não chama ``reposition_players`` para que os jogadores
        permaneçam exatamente sobre os slots da formação.
        """
        state.pending_kickoff = False
        state.awaiting_inbound = True
        inbounder = state.begin_kickoff()
        duration_s = min(1.0, state.clock.game_clock_remaining)
        elapsed, _ = state.clock.tick(duration_s)
        team_id = state.possession_team_id
        state.tick_players_on_court(elapsed, active_player_id=inbounder.player_id)
        return TransitionResult(
            action_type="kickoff",
            outcome="kickoff",
            player_id=inbounder.player_id,
            target_player_id=None,
            acting_team_id=team_id,
            possession_team_id=team_id,
            turnover=False,
            scored=False,
            points=0,
            shot_value=None,
            is_three=False,
            possession_changed=False,
            score_home=state.home_team.score,
            score_away=state.away_team.score,
            trajectory=None,
            rebounder_id=None,
            is_offensive_rebound=False,
            assist_player_id=None,
            defender_id=None,
            duration_s=elapsed,
            phase="kickoff",
        )

    def _resolve_inbound_pass(self, state: GameState) -> TransitionResult:
        """Segunda transição de reposição (D5): repõe a bola ao recebedor mais
        próximo, com passe protegido (D4) e trajetória ``inbound``."""
        state.awaiting_inbound = False
        handler = state.attacking_team.get_player(state.active_handler_id)
        receiver = resolve_inbound_receiver(state.attacking_team, handler.player_id)
        success, stealer = resolve_pass_outcome(
            handler, receiver, state.defending_team, self.rng, safety_boost=0.5
        )
        duration_s = 1.5
        acting_team_id = state.possession_team_id
        intended_to_position = None
        intended_to_player_id = None
        if not success and stealer is not None:
            to_position = stealer.court_pos.to_tuple()
            to_player_id = stealer.player_id
            intended_to_position = receiver.court_pos.to_tuple()
            intended_to_player_id = receiver.player_id
        else:
            to_position = receiver.court_pos.to_tuple()
            to_player_id = receiver.player_id
        trajectory = BallTrajectory(
            type="inbound",
            from_position=handler.court_pos.to_tuple(),
            to_position=to_position,
            from_player_id=handler.player_id,
            to_player_id=to_player_id,
            intended_to_position=intended_to_position,
            intended_to_player_id=intended_to_player_id,
        )
        outcome = "success" if success else "turnover"
        possession_intact = success
        if success:
            state.active_handler_id = receiver.player_id
            state.last_passer_id = handler.player_id
        else:
            state.flip_possession(new_handler_id=stealer.player_id)

        elapsed, violation = state.clock.tick(duration_s)
        if violation and possession_intact:
            state.flip_possession(rng=self.rng)
            outcome = "turnover"

        state.tick_players_on_court(elapsed, active_player_id=handler.player_id)
        reposition_players(state, self.rng)
        return TransitionResult(
            action_type="inbound",
            outcome=outcome,
            player_id=handler.player_id,
            target_player_id=receiver.player_id,
            acting_team_id=acting_team_id,
            possession_team_id=state.possession_team_id,
            turnover=outcome == "turnover",
            scored=False,
            points=0,
            shot_value=None,
            is_three=False,
            possession_changed=state.possession_team_id != acting_team_id,
            score_home=state.home_team.score,
            score_away=state.away_team.score,
            trajectory=trajectory,
            rebounder_id=None,
            is_offensive_rebound=False,
            assist_player_id=None,
            defender_id=stealer.player_id if stealer else None,
            duration_s=elapsed,
            phase="kickoff",
        )
