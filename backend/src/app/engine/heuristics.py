"""Heurísticas que resolvem ações e probabilidades de uma posse.

Nesta fase, o sorteio usa uma instância de ``random.Random`` com estatísticas
dos jogadores. A grade espacial já fornece pontos de extensão para regras de
distância e espaçamento mais detalhadas.
"""

from __future__ import annotations

import random

from app.engine.entities import GameState, LivePlayer, LiveTeam
from app.engine.grid import (
    DIRECTION_VECTORS,
    CourtPosition,
    Direction,
    get_target_rim,
    is_three_pointer,
)


def decide_handler_action(state: GameState, rng: random.Random) -> str:
    """Escolhe entre ``PASS``, ``MOVE`` e ``SHOOT``.

    Quanto menor o relógio de posse, maior a urgência para arremessar.
    """
    shot_clock = state.clock.shot_clock_remaining

    if shot_clock <= 2.0:
        return "SHOOT"

    # Under 7 seconds, shooting urgency increases
    if shot_clock <= 7.0:
        urgency = (7.0 - shot_clock) / 7.0
        p_shoot = 0.35 + 0.55 * urgency
    else:
        p_shoot = 0.22

    remaining_prob = 1.0 - p_shoot
    p_pass = remaining_prob * 0.52
    p_move = remaining_prob * 0.48

    choice = rng.choices(
        ["SHOOT", "PASS", "MOVE"], weights=[p_shoot, p_pass, p_move], k=1
    )[0]
    return choice


def resolve_pass_teammate(
    attacking_team: LiveTeam, current_handler_id: str, rng: random.Random
) -> LivePlayer:
    """Escolhe um dos quatro companheiros em quadra, ponderando uso."""
    teammates = [
        p
        for p in attacking_team.get_on_court_players()
        if p.player_id != current_handler_id
    ]
    weights = [max(0.05, p.attributes.usage_rate) for p in teammates]
    return rng.choices(teammates, weights=weights, k=1)[0]


def resolve_pass_outcome(
    passer: LivePlayer,
    receiver: LivePlayer,
    defending_team: LiveTeam,
    rng: random.Random,
) -> tuple[bool, LivePlayer | None]:
    """Resolve o passe e retorna sucesso ou o defensor que interceptou."""
    p_turnover = estimate_pass_turnover_probability(passer, defending_team)

    if rng.random() < p_turnover:
        # Em uma falha, o defensor é sorteado pela taxa de roubos.
        defenders = defending_team.get_on_court_players()
        steal_weights = [max(0.01, d.attributes.steal_rate) for d in defenders]
        stealer = rng.choices(defenders, weights=steal_weights, k=1)[0]
        return False, stealer

    return True, None


def estimate_pass_turnover_probability(
    passer: LivePlayer, defending_team: LiveTeam
) -> float:
    """Estimate the pass turnover probability used by the resolver."""
    avg_steal = (
        sum(p.attributes.steal_rate for p in defending_team.get_on_court_players())
        / 5.0
    )
    p_turnover = min(
        0.35, max(0.04, passer.attributes.turnover_rate * 0.7 + avg_steal * 1.5)
    )

    return p_turnover


def decide_move_direction(
    state: GameState, handler: LivePlayer, rng: random.Random
) -> Direction:
    """Choose a dribble step that reduces distance to the attacking rim."""
    options = legal_move_directions(state, handler)
    return rng.choice(options) if options else Direction.IDLE


def legal_move_directions(state: GameState, handler: LivePlayer) -> list[Direction]:
    """Return legal steps that reduce the handler's distance to the target rim."""
    rim = get_target_rim(state.is_attacking_team_home())
    distance = handler.court_pos.distance_to(rim)
    occupied = {
        player.court_pos
        for team in (state.home_team, state.away_team)
        for player in team.get_on_court_players()
        if player.player_id != handler.player_id
    }
    options = [
        direction
        for direction, (dx, dy) in DIRECTION_VECTORS.items()
        if direction != Direction.IDLE
        and CourtPosition(handler.court_pos.x + dx, handler.court_pos.y + dy)
        not in occupied
        and CourtPosition(
            handler.court_pos.x + dx, handler.court_pos.y + dy
        ).distance_to(rim)
        < distance
    ]
    return options


def resolve_move_outcome(
    handler: LivePlayer,
    defending_team: LiveTeam,
    direction: Direction,
    rng: random.Random,
) -> tuple[str, LivePlayer | None]:
    """Resolve o movimento: ``SUCCESS``, ``STRIPPED``, ``FOUL_DRAWN`` ou
    ``HOLDS_BALL``.
    """
    if direction == Direction.IDLE:
        # Parado, o jogador pode sofrer falta, ser desarmado ou manter a bola.
        roll = rng.random()
        if roll < 0.10:
            defenders = defending_team.get_on_court_players()
            weights = [max(0.01, d.attributes.foul_rate) for d in defenders]
            fouler = rng.choices(defenders, weights=weights, k=1)[0]
            return "FOUL_DRAWN", fouler
        elif roll < 0.18:
            defenders = defending_team.get_on_court_players()
            weights = [max(0.01, d.attributes.steal_rate) for d in defenders]
            stealer = rng.choices(defenders, weights=weights, k=1)[0]
            return "STRIPPED", stealer
        else:
            return "HOLDS_BALL", None

    # Um movimento ativo também pode terminar em perda de bola.
    p_strip = estimate_move_strip_probability(handler, defending_team)
    if rng.random() < p_strip:
        defenders = defending_team.get_on_court_players()
        weights = [max(0.01, d.attributes.steal_rate) for d in defenders]
        stealer = rng.choices(defenders, weights=weights, k=1)[0]
        return "STRIPPED", stealer

    return "SUCCESS", None


def estimate_move_strip_probability(
    handler: LivePlayer, defending_team: LiveTeam
) -> float:
    """Estimate the active-move strip probability used by the resolver."""
    avg_steal = (
        sum(p.attributes.steal_rate for p in defending_team.get_on_court_players())
        / 5.0
    )
    return min(0.25, max(0.03, handler.attributes.turnover_rate * 0.5 + avg_steal))


def shot_make_probability(
    shooter: LivePlayer,
    is_three: bool,
    game_state: GameState,
) -> float:
    """Calculate shot probability from attributes, fatigue, and clutch state."""
    base_pct = (
        shooter.attributes.three_pt_pct if is_three else shooter.attributes.two_pt_pct
    )
    if shooter.current_stamina < 0.40:
        stamina_penalty = (0.40 - shooter.current_stamina) * 0.25
        base_pct = max(0.15, base_pct - stamina_penalty)

    score_diff = abs(game_state.home_team.score - game_state.away_team.score)
    if game_state.clock.quarter >= 4 and score_diff <= 5:
        clutch_bonus = (shooter.attributes.clutch_factor - 0.5) * 0.12
        base_pct = min(0.95, max(0.10, base_pct + clutch_bonus))

    return base_pct


def expected_shot_points(
    shooter: LivePlayer,
    game_state: GameState,
    position: CourtPosition | None = None,
) -> float:
    """Estimate expected points for a shot from the given or current position."""
    shot_position = position or shooter.court_pos
    is_three = is_three_pointer(
        shot_position, game_state.is_attacking_team_home()
    )
    points = 3 if is_three else 2
    return points * shot_make_probability(shooter, is_three, game_state)


def resolve_shot(
    shooter: LivePlayer,
    is_team_a: bool,
    game_state: GameState,
    rng: random.Random,
) -> tuple[bool, bool, int]:
    """Resolve um arremesso aplicando distância, fadiga e clutch.

    Retorna ``(convertido, e_de_tres, pontos_conquistados)``.
    """
    is_three = is_three_pointer(shooter.court_pos, is_team_a)
    points = 3 if is_three else 2

    make_probability = shot_make_probability(shooter, is_three, game_state)
    is_made = rng.random() < make_probability
    return is_made, is_three, (points if is_made else 0)


def resolve_rebound(
    game_state: GameState, rng: random.Random
) -> tuple[LivePlayer, bool]:
    """Sorteia o rebote entre os dez jogadores em quadra.

    Retorna ``(rebotador, e_rebote_ofensivo)``.
    """
    off_players = game_state.attacking_team.get_on_court_players()
    def_players = game_state.defending_team.get_on_court_players()

    # O peso defensivo inclui a vantagem média de rebote da defesa.
    off_weights = [max(0.02, p.attributes.rebound_rate * 1.0) for p in off_players]
    def_weights = [
        max(0.05, (0.15 + (1.0 - p.attributes.rebound_rate * 0.5)) * 1.8)
        for p in def_players
    ]

    all_players = off_players + def_players
    all_weights = off_weights + def_weights

    rebounder = rng.choices(all_players, weights=all_weights, k=1)[0]
    is_offensive = rebounder.team_id == game_state.attacking_team.team_id
    return rebounder, is_offensive
