import assert from 'node:assert/strict';
import test from 'node:test';

import { resolveTeamDecisionModes } from '../src/pages/MatchBroadcast/decisionModes.ts';

test('uses explicit per-side legendsPolicies when returned by backend', () => {
  const modes = resolveTeamDecisionModes({
    legendsSides: ['home', 'away'],
    legendsPolicies: { home: 'legends_ev', away: 'legends_rl' },
    policyVersion: 'legends-mixed-v1',
  });

  assert.deepEqual(modes, { home: 'legends_ev', away: 'legends_rl' });
});

test('defaults omitted side to heuristic when legendsPolicies specifies one side', () => {
  const modes = resolveTeamDecisionModes({
    legendsSides: ['away'],
    legendsPolicies: { away: 'legends_rl' },
    policyVersion: 'legends-ppo-v1',
  });

  assert.deepEqual(modes, { home: 'heuristic', away: 'legends_rl' });
});

test('derives modes from legacy legendsSides and policyVersion when legendsPolicies is absent', () => {
  assert.deepEqual(
    resolveTeamDecisionModes({
      legendsSides: [],
      policyVersion: 'heuristic-v1',
    }),
    { home: 'heuristic', away: 'heuristic' },
  );

  assert.deepEqual(
    resolveTeamDecisionModes({
      legendsSides: ['home'],
      policyVersion: 'legends-ev-v1',
    }),
    { home: 'legends_ev', away: 'heuristic' },
  );

  assert.deepEqual(
    resolveTeamDecisionModes({
      legendsSides: ['home', 'away'],
      policyVersion: 'legends-ppo-v1',
    }),
    { home: 'legends_rl', away: 'legends_rl' },
  );
});

test('uses local fallback modes to disambiguate legacy mixed simulations without legendsPolicies', () => {
  const modes = resolveTeamDecisionModes(
    {
      legendsSides: ['home', 'away'],
      policyVersion: 'legends-mixed-v1',
    },
    { home: 'legends_rl', away: 'legends_ev' },
  );

  assert.deepEqual(modes, { home: 'legends_rl', away: 'legends_ev' });
});
