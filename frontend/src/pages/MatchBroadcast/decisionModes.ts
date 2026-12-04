import type { DecisionMode, SimulationResponse } from '../../types/matchBroadcast';

type Side = 'home' | 'away';
type SimulationPolicyMeta = Pick<
  SimulationResponse['simulation'],
  'legendsSides' | 'legendsPolicies' | 'policyVersion'
>;

function isLegendsMode(mode: DecisionMode | undefined): mode is Exclude<DecisionMode, 'heuristic'> {
  return mode === 'legends_ev' || mode === 'legends_rl';
}

export function resolveTeamDecisionModes(
  simulationMeta: SimulationPolicyMeta,
  fallbackModes: Partial<Record<Side, DecisionMode>> = {},
): Record<Side, DecisionMode> {
  const policies = simulationMeta.legendsPolicies;
  if (policies && (policies.home || policies.away)) {
    return {
      home: policies.home ?? 'heuristic',
      away: policies.away ?? 'heuristic',
    };
  }

  const sides = new Set(simulationMeta.legendsSides ?? []);
  const resolveSide = (side: Side): DecisionMode => {
    if (!sides.has(side)) return 'heuristic';
    if (simulationMeta.policyVersion === 'legends-ppo-v1') return 'legends_rl';
    if (simulationMeta.policyVersion === 'legends-ev-v1') return 'legends_ev';
    if (simulationMeta.policyVersion === 'legends-mixed-v1') {
      return isLegendsMode(fallbackModes[side]) ? fallbackModes[side] : 'legends_ev';
    }
    return 'legends_ev';
  };

  return {
    home: resolveSide('home'),
    away: resolveSide('away'),
  };
}
