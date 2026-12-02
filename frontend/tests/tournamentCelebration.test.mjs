import assert from 'node:assert/strict';
import test from 'node:test';
import {
  getCompletedTournamentMatch,
  getTournamentOutcome,
  getTournamentOutcomeForSimulation,
} from '../src/pages/MatchBroadcast/tournamentCelebration.ts';

const matchup = {
  playerTeamId: 'player-team',
  homeTeamId: 'player-team',
  awayTeamId: 'opponent',
  roundNumber: 0,
  finalRoundNumber: 2,
};

test('does not show a tournament result for spectators or unrelated matches', () => {
  assert.equal(getTournamentOutcome({ ...matchup, playerTeamId: null, winnerTeamId: 'opponent' }), null);
  assert.equal(getTournamentOutcome({ ...matchup, playerTeamId: 'spectator-team', winnerTeamId: 'opponent' }), null);
});

test('shows elimination as soon as the player team loses any round', () => {
  assert.deepEqual(getTournamentOutcome({ ...matchup, winnerTeamId: 'opponent' }), {
    kind: 'tournament-loss',
    headline: 'eliminated',
  });
});

test('labels a final loss as runner-up and a final win as champion', () => {
  const finalMatchup = { ...matchup, roundNumber: 2 };
  assert.deepEqual(getTournamentOutcome({ ...finalMatchup, winnerTeamId: 'opponent' }), {
    kind: 'tournament-loss',
    headline: 'runner_up',
  });
  assert.deepEqual(getTournamentOutcome({ ...finalMatchup, winnerTeamId: 'player-team' }), {
    kind: 'tournament-win',
    headline: 'champions',
  });
});

test('does not show a result when the player team advances before the final', () => {
  assert.equal(getTournamentOutcome({ ...matchup, winnerTeamId: 'player-team' }), null);
});

test('classifies quick-sim results using the simulated matchup and winner', () => {
  const simulation = {
    teams: {
      home: { teamId: 'player-team' },
      away: { teamId: 'opponent' },
    },
    summary: { winnerTeamId: 'player-team' },
  };

  assert.deepEqual(
    getTournamentOutcomeForSimulation({
      simulation,
      playerTeamId: 'player-team',
      roundNumber: 2,
      finalRoundNumber: 2,
    }),
    { kind: 'tournament-win', headline: 'champions' },
  );
});

test('finds a completed final for the winning player team when reopening the bracket', () => {
  const bracket = {
    rounds: [
      {
        round_number: 0,
        matches: [
          {
            match_id: 'quarterfinal',
            home_team: { id: 'player-team' },
            away_team: { id: 'opponent' },
            winner_team_id: 'player-team',
          },
        ],
      },
      {
        round_number: 2,
        matches: [
          {
            match_id: 'final',
            home_team: { id: 'player-team' },
            away_team: { id: 'finalist' },
            winner_team_id: 'player-team',
          },
        ],
      },
    ],
  };

  assert.deepEqual(getCompletedTournamentMatch({ bracket, playerTeamId: 'player-team' }), {
    matchId: 'final',
    roundNumber: 2,
    finalRoundNumber: 2,
    outcome: { kind: 'tournament-win', headline: 'champions' },
  });
});
