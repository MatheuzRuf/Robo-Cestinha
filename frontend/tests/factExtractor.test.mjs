import assert from 'node:assert/strict';
import test from 'node:test';
import { sampleCommentaryFrames } from '../src/pages/MatchBroadcast/commentaryFrameSampling.ts';
import { FactExtractor, phaseForFrame, timeLeftForFrame } from '../src/pages/MatchBroadcast/factExtractor.ts';
import {
  buildCommentarySnapshot,
  buildMatchCommentarySnapshots,
  canEmitFallback,
  fallbackDelayMs,
  pickFallback,
} from '../src/pages/MatchBroadcast/commentarySnapshot.ts';
import { serializeCommentarySnapshot } from '../src/pages/MatchBroadcast/commentarySnapshotPayload.ts';

const teams = {
  home: 'home',
  away: 'away',
};

function stats({ home = 0, away = 0, playerPoints = {}, playerFouls = {}, teamFouls = {} } = {}) {
  return {
    score: { home, away },
    teamIds: teams,
    teamNames: { home: 'Warriors', away: 'Celtics' },
    teamFouls,
    playerNames: { curry: 'Curry', lebron: 'LeBron', tatum: 'Tatum' },
    playerTeamIds: { curry: 'home', lebron: 'home', tatum: 'home' },
    playerPoints,
    playerFouls,
  };
}

function event(iteration, sequence, type, teamId, playerId, pointsScored) {
  return {
    iteration,
    sequence,
    type,
    teamId,
    playerId,
    targetPlayerId: null,
    data: pointsScored === undefined ? {} : { pointsScored },
  };
}

const extractor = new FactExtractor();

test('samples commentary moments throughout the match', () => {
  const frames = Array.from({ length: 100 }, (_, index) => index);
  const sampled = sampleCommentaryFrames(frames);

  assert.equal(sampled.length, 12);
  assert.ok(sampled[0] > frames[0]);
  assert.ok(sampled.at(-1) < frames.at(-1));
  assert.ok(sampled.some((frame) => frame > frames[0] && frame < frames.at(-1)));
  assert.deepEqual(sampleCommentaryFrames([7]), [7]);
  assert.deepEqual(sampleCommentaryFrames([]), []);
});

test('uses scene-specific fallback delays and a global fallback cooldown', () => {
  assert.equal(fallbackDelayMs(500, 1000, 0), 12_000);
  assert.equal(fallbackDelayMs(500, 1000, 10), 12_000);
  assert.equal(fallbackDelayMs(500, 1000, 20), 30_000);
  assert.equal(fallbackDelayMs(900, 1000, 20), 8_000);

  assert.equal(canEmitFallback(1000, 0, 12_999, 500, 1000, 0), false);
  assert.equal(canEmitFallback(1000, 0, 13_000, 500, 1000, 0), true);
  assert.equal(canEmitFallback(1000, 1000, 25_999, 900, 1000, 0), false);
  assert.equal(canEmitFallback(1000, 1000, 26_000, 900, 1000, 0), true);
});

test('selects fallback lines that match the score and game phase', () => {
  const firstLine = () => 0;
  assert.equal(pickFallback(188, 1000, 20, 'en-US', firstLine), null);
  assert.equal(pickFallback(532, 1000, 27, 'en-US', firstLine), null);
  assert.equal(pickFallback(368, 1000, 0, 'en-US', firstLine), 'Every possession matters now!');
  assert.equal(pickFallback(368, 1000, 10, 'en-US', firstLine), 'This is getting intense!');
  assert.equal(pickFallback(368, 1000, 20, 'en-US', firstLine), null);
  assert.equal(pickFallback(900, 1000, 20, 'en-US', firstLine), 'What a finish to this game!');
});

test('emits scoring milestones only when current stats cross a threshold', () => {
  const current = stats({ home: 20, playerPoints: { tatum: 20 } });
  const previous = stats({ home: 18, playerPoints: { tatum: 18 } });
  const history = [event(50, 1, 'shot_made', 'home', 'tatum', 2)];
  const facts = extractor.extract(history, 50, 100, current, previous);

  assert.ok(facts.some(({ kind, text }) => kind === 'milestone' && text === 'Tatum just hit 20'));
  assert.ok(!extractor.extract(history, 50, 100, current).some(({ kind }) => kind === 'milestone'));
});

test('emits team milestones when the score crosses 50, 75, or 100', () => {
  for (const [previousScore, score, threshold] of [
    [49, 50, 50],
    [74, 75, 75],
    [99, 100, 100],
  ]) {
    extractor.reset();
    const facts = extractor.extract([], 40, 100, stats({ home: score }), stats({ home: previousScore }));
    assert.ok(facts.some(({ kind, text }) => kind === 'milestone' && text.includes(String(threshold))));
  }
});

test('suppresses an unchanged top fact on the next extraction', () => {
  const history = [
    event(22, 1, 'shot_made', 'home', 'curry', 3),
    event(25, 2, 'shot_made', 'home', 'curry', 3),
    event(28, 3, 'shot_made', 'home', 'curry', 3),
  ];
  const current = stats({ home: 9, playerPoints: { curry: 9 } });
  const first = extractor.extract(history, 30, 100, current);
  const next = extractor.extract(history, 30, 100, current, null, first[0]);

  assert.equal(first[0]?.kind, 'run');
  assert.match(first[0]?.text ?? '', /9-point run/);
  assert.ok(!next.some(({ text }) => text === first[0]?.text));
});

test('does not reuse a scoring run that ended outside the recent window', () => {
  const history = [event(1, 1, 'shot_made', 'home', 'curry', 3), event(2, 2, 'shot_made', 'home', 'curry', 3)];
  const facts = extractor.extract(history, 30, 100, stats({ home: 6, playerPoints: { curry: 6 } }));

  assert.ok(!facts.some(({ kind }) => kind === 'run'));
});

test('does not re-emit a run after its cooldown has elapsed within a game', () => {
  const history = [
    event(47, 1, 'shot_made', 'home', 'curry', 3),
    event(49, 2, 'shot_made', 'home', 'curry', 3),
    event(50, 3, 'shot_made', 'home', 'curry', 3),
    event(51, 4, 'shot_made', 'home', 'curry', 3),
  ];
  const cooldownExtractor = new FactExtractor();
  const statsAtFrame = stats({ home: 9, playerPoints: { curry: 9 } });

  assert.ok(cooldownExtractor.extract(history, 49, 1000, statsAtFrame).some(({ kind }) => kind === 'run'));
  assert.ok(!cooldownExtractor.extract(history, 50, 1000, statsAtFrame).some(({ kind }) => kind === 'run'));
  assert.ok(!cooldownExtractor.extract(history, 51, 1000, statsAtFrame).some(({ kind }) => kind === 'run'));
  assert.ok(!cooldownExtractor.extract(history, 55, 1000, statsAtFrame).some(({ kind }) => kind === 'run'));
});

test('emits each fact key once per game and clears emitted keys on reset', () => {
  const gameExtractor = new FactExtractor();
  const firstHistory = [event(1, 1, 'shot_made', 'home', 'curry', 2)];
  const firstFacts = gameExtractor.extract(
    firstHistory,
    100,
    1000,
    stats({ home: 40, away: 10, playerPoints: { curry: 20 } }),
  );
  const nextHistory = [...firstHistory, event(150, 2, 'shot_made', 'home', 'curry', 2)];
  const laterFacts = gameExtractor.extract(
    nextHistory,
    200,
    1000,
    stats({ home: 42, away: 10, playerPoints: { curry: 20 } }),
  );

  assert.ok(firstFacts.some(({ kind, text }) => kind === 'top' && text === 'Curry leads all scorers'));
  assert.ok(firstFacts.some(({ kind, text }) => kind === 'cold' && text.startsWith('Warriors ice cold')));
  assert.ok(firstFacts.some(({ kind, text }) => kind === 'blowout' && text === 'Warriors up by 30 points'));
  assert.ok(!laterFacts.some(({ kind }) => ['top', 'cold', 'blowout'].includes(kind)));

  const endgameFacts = gameExtractor.extract([], 900, 1000, stats({ home: 42, away: 10 }));
  const laterEndgameFacts = gameExtractor.extract([], 950, 1000, stats({ home: 42, away: 10 }));
  assert.ok(endgameFacts.some(({ kind }) => kind === 'endgame'));
  assert.ok(!laterEndgameFacts.some(({ kind }) => kind === 'endgame'));

  gameExtractor.reset();
  const resetFacts = gameExtractor.extract(
    firstHistory,
    100,
    1000,
    stats({ home: 40, away: 10, playerPoints: { curry: 20 } }),
  );
  assert.ok(resetFacts.some(({ kind, text }) => kind === 'top' && text === 'Curry leads all scorers'));
});

test('does not turn routine scores or turnovers into facts', () => {
  const history = [
    event(17, 1, 'shot_made', 'home', 'tatum', 2),
    event(18, 2, 'turnover', 'away', 'curry'),
    event(20, 3, 'turnover', 'away', 'curry'),
  ];
  const facts = extractor.extract(history, 20, 100, stats({ home: 2, playerPoints: { tatum: 2 } }));

  assert.ok(!facts.some(({ kind }) => kind === 'milestone' || kind === 'top' || kind === 'turnovers'));
});

test('requires a 15-point lead and five-point margin for a top-scorer fact', () => {
  const eligible = extractor.extract(
    [],
    40,
    100,
    stats({ home: 30, away: 20, playerPoints: { tatum: 16, curry: 11 } }),
  );
  const ineligible = extractor.extract(
    [],
    40,
    100,
    stats({ home: 24, away: 20, playerPoints: { tatum: 14, curry: 10 } }),
  );

  assert.ok(eligible.some(({ kind, text }) => kind === 'top' && text === 'Tatum leads all scorers'));
  assert.ok(!ineligible.some(({ kind }) => kind === 'top'));
});

test('recognizes a player making at least three of their last four attempts', () => {
  const history = [];
  let sequence = 0;
  for (let frame = 20; frame < 24; frame += 1) {
    history.push(event(frame, sequence++, 'shot_attempted', 'home', 'curry'));
    const made = frame !== 22;
    history.push(event(frame, sequence++, made ? 'shot_made' : 'shot_missed', 'home', 'curry', made ? 2 : undefined));
  }
  const facts = extractor.extract(history, 24, 100, stats({ home: 6, playerPoints: { curry: 6 } }));

  assert.ok(facts.some(({ kind, text }) => kind === 'hot' && text === 'Curry is heating up'));
});

test('emits cold-stretch and blowout facts at their thresholds', () => {
  const history = [event(1, 1, 'shot_made', 'home', 'curry', 2)];
  const beforeColdThreshold = extractor.extract(history, 12, 100, stats({ home: 2 }));
  const cold = extractor.extract(history, 13, 100, stats({ home: 2 }));
  const blowout = extractor.extract([], 50, 100, stats({ home: 40, away: 20 }));

  assert.ok(!beforeColdThreshold.some(({ kind }) => kind === 'cold'));
  assert.ok(cold.some(({ kind, text }) => kind === 'cold' && text.includes('ice cold')));
  assert.ok(blowout.some(({ kind, text }) => kind === 'blowout' && text.includes('20')));
});

test('emits a cold-stretch fact only once during a drought', () => {
  const history = [
    event(1, 1, 'shot_made', 'home', 'curry', 2),
    ...Array.from({ length: 6 }, (_, index) => event(12 + index * 10, index + 2, 'shot_made', 'away', 'lebron', 2)),
  ];
  const coldExtractor = new FactExtractor();
  const coldFacts = [];

  for (let frame = 13; frame <= 62; frame += 1) {
    coldFacts.push(
      ...coldExtractor.extract(history, frame, 1000, stats({ home: 2 })).filter(({ kind }) => kind === 'cold'),
    );
  }

  assert.equal(coldFacts.length, 1);
  assert.match(coldFacts[0].text, /ice cold/);
  assert.ok(!/\bframes?\b|scoreless for|\d+-point game|\d+\/\d+/i.test(coldFacts[0].text));
});

test('counts three lead changes in the last fifteen frames', () => {
  const history = [
    event(1, 1, 'shot_made', 'home', 'curry', 2),
    event(21, 2, 'shot_made', 'away', 'lebron', 3),
    event(22, 3, 'shot_made', 'home', 'curry', 4),
    event(23, 4, 'shot_made', 'away', 'lebron', 4),
  ];
  const facts = extractor.extract(history, 30, 100, stats({ home: 6, away: 7 }));

  assert.ok(facts.some(({ kind, text }) => kind === 'lead' && text === 'three lead changes lately'));
});

test('ranks endgame first and emits number-grounded facts', () => {
  const facts = extractor.extract(
    [],
    90,
    100,
    stats({
      home: 40,
      away: 38,
      playerPoints: { tatum: 20 },
      playerFouls: { tatum: 4 },
      teamFouls: { home: 5 },
    }),
  );

  assert.equal(facts[0]?.kind, 'endgame');
  assert.match(facts[0]?.text ?? '', /crunch time/i);
  assert.ok(facts.some(({ kind }) => kind === 'close'));
  assert.ok(facts.some(({ kind }) => kind === 'foulTrouble'));
  assert.ok(facts.length <= FactExtractor.MAX_FACTS);
  assert.ok(facts.every(({ text }) => /^[\x20-\x7e]+$/.test(text) && text.length <= 60));
  assert.ok(facts.every(({ text }) => !/\bframes?\b|scoreless for|\d+-point game|\d+\/\d+/i.test(text)));
});

test('maps iterations to basketball phases and remaining time', () => {
  assert.equal(phaseForFrame(0, 1000), 'Q1');
  assert.equal(phaseForFrame(250, 1000), 'Q2');
  assert.equal(phaseForFrame(500, 1000), 'Q3');
  assert.equal(phaseForFrame(750, 1000), 'Q4');
  assert.equal(phaseForFrame(900, 1000), 'crunch time');
  assert.equal(timeLeftForFrame(833, 1000), '~8 min left');
  assert.equal(timeLeftForFrame(960, 1000), 'under 2 min');
  assert.equal(timeLeftForFrame(979, 1000), '~1 minute left');
  assert.equal(timeLeftForFrame(997, 1000), 'final seconds');
  assert.ok(!/frames?/i.test(timeLeftForFrame(997, 1000)));
});

test('builds milestones using the previous simulation frame stats', () => {
  const teams = {
    home: { teamId: 'home', name: 'Warriors', abbreviation: 'GSW' },
    away: { teamId: 'away', name: 'Celtics', abbreviation: 'BOS' },
  };
  const players = [{ playerId: 'tatum', teamId: 'home', side: 'home', name: 'Tatum', position: 'F' }];
  const snapshot = buildCommentarySnapshot({
    events: [event(1, 1, 'shot_made', 'home', 'tatum', 8), event(2, 2, 'shot_made', 'home', 'tatum', 2)],
    frame: { iteration: 2, score: { home: 10, away: 0 } },
    previousFrame: { iteration: 1, score: { home: 8, away: 0 } },
    totalFrames: 100,
    players,
    teams,
  });

  assert.ok(snapshot.facts.some(({ kind, text }) => kind === 'milestone' && text === 'Tatum just hit 10'));
});

test('buildMatchCommentarySnapshots suppresses an unchanged previous top fact', () => {
  const simulation = {
    match: { matchId: 'match', sessionHash: '#RC-1234-BOS', status: 'complete' },
    simulation: {
      status: 'complete',
      iterationsLimit: 4,
      iterationsCompleted: 4,
      overtimeIterations: 0,
      terminationReason: 'complete',
    },
    teams: {
      home: { teamId: 'home', name: 'Warriors', abbreviation: 'GSW' },
      away: { teamId: 'away', name: 'Celtics', abbreviation: 'BOS' },
    },
    players: [{ playerId: 'curry', teamId: 'home', side: 'home', name: 'Curry', position: 'G' }],
    frames: Array.from({ length: 5 }, (_, iteration) => ({
      iteration,
      score: { home: iteration < 2 ? 0 : 6, away: 0 },
    })),
    events: [
      event(2, 1, 'shot_made', 'home', 'curry', 3),
      event(2, 2, 'shot_made', 'home', 'curry', 3),
      event(3, 3, 'foul', 'away', 'curry'),
    ],
    summary: { homeScore: 6, awayScore: 0, winnerTeamId: 'home' },
  };
  const snapshots = buildMatchCommentarySnapshots(simulation);

  assert.equal(snapshots.length, 2);
  const firstRun = snapshots[0].facts.find(({ kind }) => kind === 'run');
  assert.ok(firstRun);
  assert.ok(!snapshots[1].facts.some(({ text }) => text === firstRun.text));
});

test('caps facts and ignores future or malformed events', () => {
  const history = [
    null,
    event(100, 1, 'shot_made', 'home', 'curry', 50),
    ...Array.from({ length: 200 }, (_, index) =>
      event(index % 90, index + 2, 'turnover', index % 2 ? 'home' : 'away', '', 0),
    ),
  ];
  const facts = extractor.extract(
    history,
    90,
    100,
    stats({
      home: 40,
      away: 38,
      playerPoints: { lebron: 20 },
      playerFouls: { lebron: 5 },
      teamFouls: { home: 6, away: 5 },
    }),
    stats({ home: 38, away: 38, playerPoints: { lebron: 18 } }),
  );

  assert.ok(facts.length <= FactExtractor.MAX_FACTS);
  assert.ok(facts.some(({ kind }) => ['milestone', 'lead', 'run', 'hot', 'top', 'endgame'].includes(kind)));
  assert.ok(facts.every(({ text }) => text.length <= 60 && !/["']/.test(text)));
  assert.ok(facts.every(({ text }) => !/\bframes?\b|scoreless for|\d+-point game|\d+\/\d+/i.test(text)));
  assert.ok(!facts.some(({ kind }) => kind === 'turnovers'));
});

test('serializes only the compact ranked fact payload', () => {
  const snapshot = {
    f: 30,
    tf: 100,
    ev: [],
    st: { sc: { h: 20, a: 2 }, tf: {}, pp: {}, pf: {} },
    facts: [{ kind: 'hot', text: 'LeBron is heating up' }],
    topFact: { kind: 'hot', text: 'LeBron is heating up' },
  };
  const payload = serializeCommentarySnapshot(snapshot);

  assert.deepEqual(payload.fx, [{ k: 'hot', t: 'LeBron is heating up' }]);
  assert.equal(payload.phase, 'Q2');
  assert.equal(payload.left, '~34 min left');
  assert.equal('facts' in payload, false);
  assert.equal('topFact' in payload, false);
});
