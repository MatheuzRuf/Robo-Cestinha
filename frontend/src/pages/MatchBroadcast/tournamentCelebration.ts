import type { SimulationResponse } from '../../types/matchBroadcast';
import type { BracketSnapshot } from '../../types/bracket';

export type TournamentCelebrationKind = 'tournament-win' | 'tournament-loss';
export type TournamentCelebrationHeadline = 'champions' | 'runner_up' | 'eliminated';

export interface TournamentStats {
  simulation: SimulationResponse;
  playerTeamId: string;
  roundNumber: number;
  finalRoundNumber: number;
}

export interface TournamentOutcome {
  kind: TournamentCelebrationKind;
  headline: TournamentCelebrationHeadline;
}

export interface CompletedTournamentMatch {
  matchId: string;
  roundNumber: number;
  finalRoundNumber: number;
  outcome: TournamentOutcome;
}

export function getTournamentOutcome({
  playerTeamId,
  homeTeamId,
  awayTeamId,
  winnerTeamId,
  roundNumber,
  finalRoundNumber,
}: {
  playerTeamId: string | null;
  homeTeamId: string;
  awayTeamId: string;
  winnerTeamId: string | null;
  roundNumber: number | null;
  finalRoundNumber: number | null;
}): TournamentOutcome | null {
  if (
    !playerTeamId ||
    !winnerTeamId ||
    roundNumber === null ||
    finalRoundNumber === null ||
    (playerTeamId !== homeTeamId && playerTeamId !== awayTeamId)
  ) {
    return null;
  }

  const isFinal = roundNumber === finalRoundNumber;
  if (winnerTeamId === playerTeamId) {
    return isFinal ? { kind: 'tournament-win', headline: 'champions' } : null;
  }

  return {
    kind: 'tournament-loss',
    headline: isFinal ? 'runner_up' : 'eliminated',
  };
}

export function getTournamentOutcomeForSimulation({
  simulation,
  playerTeamId,
  roundNumber,
  finalRoundNumber,
}: {
  simulation: SimulationResponse;
  playerTeamId: string | null;
  roundNumber: number | null;
  finalRoundNumber: number | null;
}): TournamentOutcome | null {
  return getTournamentOutcome({
    playerTeamId,
    homeTeamId: simulation.teams.home.teamId,
    awayTeamId: simulation.teams.away.teamId,
    winnerTeamId: simulation.summary.winnerTeamId,
    roundNumber,
    finalRoundNumber,
  });
}

export function getCompletedTournamentMatch({
  bracket,
  playerTeamId,
}: {
  bracket: BracketSnapshot | null;
  playerTeamId: string | null;
}): CompletedTournamentMatch | null {
  const rounds = bracket?.rounds ?? [];
  const finalRoundNumber = rounds[rounds.length - 1]?.round_number;
  if (!playerTeamId || finalRoundNumber === undefined) return null;

  for (const round of rounds) {
    for (const match of round.matches) {
      if (!match.match_id || !match.home_team || !match.away_team || !match.winner_team_id) continue;

      const outcome = getTournamentOutcome({
        playerTeamId,
        homeTeamId: match.home_team.id,
        awayTeamId: match.away_team.id,
        winnerTeamId: match.winner_team_id,
        roundNumber: round.round_number,
        finalRoundNumber,
      });
      if (outcome) {
        return {
          matchId: match.match_id,
          roundNumber: round.round_number,
          finalRoundNumber,
          outcome,
        };
      }
    }
  }

  return null;
}

const SEEN_TOURNAMENT_OUTCOME_PREFIX = 'robo-cestinha:seen-tournament-outcome:';

function seenOutcomeKey(sessionHash: string, matchId: string): string {
  return `${SEEN_TOURNAMENT_OUTCOME_PREFIX}${sessionHash}:${matchId}`;
}

export function hasSeenTournamentOutcome(sessionHash: string, matchId: string): boolean {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return false;
    return window.sessionStorage.getItem(seenOutcomeKey(sessionHash, matchId)) === '1';
  } catch {
    return false;
  }
}

export function markTournamentOutcomeSeen(sessionHash: string, matchId: string): void {
  try {
    if (typeof window === 'undefined' || !window.sessionStorage) return;
    window.sessionStorage.setItem(seenOutcomeKey(sessionHash, matchId), '1');
  } catch {
    // Ignore storage quota or privacy-mode failures.
  }
}
