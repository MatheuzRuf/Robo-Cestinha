import type {
  SimulationEvent,
  SimulationFrame,
  SimulationPlayer,
  SimulationResponse,
  SimulationTeam,
} from '../../types/matchBroadcast';
import { sampleCommentaryFrames } from './commentaryFrameSampling.ts';
import { FactExtractor, type CommentaryFact, type GameStats } from './factExtractor.ts';

export interface CommentaryEventSnapshot {
  f: number;
  ty: string;
  p: string;
  tm: string;
  pts?: number;
  d?: string;
}

export interface CommentarySnapshot {
  f: number;
  tf: number;
  ev: CommentaryEventSnapshot[];
  st: {
    sc: { h: number; a: number };
    teams?: { h: string; a: string };
    tf: Record<string, number>;
    pp: Record<string, number>;
    pf: Record<string, number>;
  };
  facts: readonly CommentaryFact[];
  topFact: CommentaryFact | null;
}

export interface FallbackContext {
  homeTeamName: string;
  awayTeamName: string;
  homeScore: number;
  awayScore: number;
}

const eventTypeLabels: Record<string, string> = {
  shot_made: 'Score',
  foul: 'Foul',
  timeout: 'Timeout',
  turnover: 'Turnover',
  steal: 'Steal',
  pass_intercepted: 'Steal',
  rebound: 'Rebound',
  block: 'Block',
  substitution: 'Substitution',
  quarter_end: 'QuarterEnd',
};

export const SIGNIFICANT_COMMENTARY_EVENTS = new Set([
  'shot_made',
  'foul',
  'timeout',
  'turnover',
  'steal',
  'pass_intercepted',
  'block',
  'substitution',
  'quarter_end',
]);

const RECENT_EVENT_WINDOW_SIZE = 40;
const factExtractor = new FactExtractor();

type FallbackScene = 'CloseGame' | 'Endgame' | 'Generic';

interface FallbackLine {
  text: string;
  scene: FallbackScene;
}

const FALLBACK_COMMENTARY_LINES: Record<'en-US' | 'pt-BR', readonly FallbackLine[]> = {
  'en-US': [
    { text: 'Every possession matters now!', scene: 'CloseGame' },
    { text: 'One stop could swing this one!', scene: 'CloseGame' },
    { text: 'The pressure is on — who blinks first?', scene: 'CloseGame' },
    { text: 'What a finish to this game!', scene: 'Endgame' },
    { text: "They're leaving it all on the floor!", scene: 'Endgame' },
    { text: 'This is getting intense!', scene: 'Generic' },
    { text: 'You can feel the energy in the arena!', scene: 'Generic' },
    { text: 'The crowd is on its feet!', scene: 'Generic' },
    { text: 'Both teams are still searching for a rhythm.', scene: 'Generic' },
    { text: 'The pace is shifting with every trip down the floor.', scene: 'Generic' },
    { text: 'The next play could change the momentum.', scene: 'Generic' },
    { text: 'Neither side is giving ground.', scene: 'Generic' },
    { text: 'There is plenty of basketball left to play.', scene: 'Generic' },
    { text: 'The energy keeps building in the arena.', scene: 'Generic' },
    { text: 'Both benches are watching every possession.', scene: 'Generic' },
    { text: 'The game is finding a new gear.', scene: 'Generic' },
    { text: 'A big moment could be just around the corner.', scene: 'Generic' },
  ],
  'pt-BR': [
    { text: 'Cada posse pode decidir o jogo!', scene: 'CloseGame' },
    { text: 'Uma defesa pode mudar tudo!', scene: 'CloseGame' },
    { text: 'A pressão aumentou: quem vai ceder?', scene: 'CloseGame' },
    { text: 'Que reta final!', scene: 'Endgame' },
    { text: 'Eles estão deixando tudo em quadra!', scene: 'Endgame' },
    { text: 'O jogo está ficando intenso!', scene: 'Generic' },
    { text: 'A energia da arena está contagiante!', scene: 'Generic' },
    { text: 'A torcida está de pé!', scene: 'Generic' },
    { text: 'Os dois times ainda buscam entrar no ritmo.', scene: 'Generic' },
    { text: 'O ritmo muda a cada ataque.', scene: 'Generic' },
    { text: 'A próxima jogada pode mudar o embalo.', scene: 'Generic' },
    { text: 'Nenhum dos lados está cedendo espaço.', scene: 'Generic' },
    { text: 'Ainda tem muito jogo pela frente.', scene: 'Generic' },
    { text: 'A energia cresce a cada posse.', scene: 'Generic' },
    { text: 'Os dois bancos acompanham cada posse.', scene: 'Generic' },
    { text: 'A partida está ganhando outro ritmo.', scene: 'Generic' },
    { text: 'Um grande momento pode estar chegando.', scene: 'Generic' },
  ],
};

function buildContextualFallbacks(context: FallbackContext, scene: FallbackScene, locale: 'en-US' | 'pt-BR'): string[] {
  const { homeTeamName, awayTeamName, homeScore, awayScore } = context;
  const margin = Math.abs(homeScore - awayScore);
  const leader = homeScore >= awayScore ? homeTeamName : awayTeamName;
  const trailer = homeScore >= awayScore ? awayTeamName : homeTeamName;

  if (locale === 'pt-BR') {
    if (margin === 0) {
      return [
        `Tudo igual entre ${homeTeamName} e ${awayTeamName}, com a torcida em pé!`,
        `${homeTeamName} e ${awayTeamName} seguem empatados ponto a ponto!`,
      ];
    }
    if (scene === 'Endgame') {
      return [
        `Reta final eletrizante com o ${leader} na frente por ${margin} pontos!`,
        `O ${trailer} precisa reagir agora para tirar a vantagem do ${leader}!`,
      ];
    }
    if (scene === 'CloseGame') {
      return [
        `Jogo apertado: ${leader} lidera por apenas ${margin} pontos sobre o ${trailer}!`,
        `O ${trailer} encosta no placar e aumenta a pressão sobre o ${leader}!`,
      ];
    }
    return [
      `${leader} controla o ritmo da partida diante do ${trailer}.`,
      `O ${trailer} busca respostas em quadra para frear o ${leader}.`,
    ];
  }

  if (margin === 0) {
    return [
      `${homeTeamName} and ${awayTeamName} are deadlocked as the pace ramps up!`,
      `All tied up between ${homeTeamName} and ${awayTeamName}, every trip counts!`,
    ];
  }
  if (scene === 'Endgame') {
    return [
      `Crunch time with ${leader} holding a ${margin}-point edge over ${trailer}!`,
      `${trailer} needs a quick answer to catch ${leader} down the stretch!`,
    ];
  }
  if (scene === 'CloseGame') {
    return [
      `Razor-thin margin as ${leader} clings to a ${margin}-point lead over ${trailer}!`,
      `${trailer} is right on ${leader}'s heels in this tight battle!`,
    ];
  }
  return [
    `${leader} sets the tempo while ${trailer} looks to swing momentum.`,
    `${trailer} tries to tighten up defensively against ${leader}.`,
  ];
}

export function pickFallback(
  frame: number,
  totalFrames: number,
  pointDiff: number,
  locale: 'en-US' | 'pt-BR',
  random: () => number = Math.random,
  usedLines: ReadonlySet<string> = new Set(),
  context?: FallbackContext,
): string | null {
  const endgame = frame >= 0.9 * totalFrames;
  const close = Math.abs(pointDiff) <= 5;
  const blowout = Math.abs(pointDiff) >= 15;

  if (blowout && !endgame) return null;

  const scene: FallbackScene = endgame ? 'Endgame' : close ? 'CloseGame' : 'Generic';
  if (context) {
    const contextual = buildContextualFallbacks(context, scene, locale).filter((text) => !usedLines.has(text));
    if (contextual.length > 0 && random() < 0.65) {
      return contextual[Math.floor(random() * contextual.length)];
    }
  }

  const candidates = FALLBACK_COMMENTARY_LINES[locale].filter(
    (line) => (line.scene === scene || (scene !== 'Generic' && line.scene === 'Generic')) && !usedLines.has(line.text),
  );
  if (candidates.length === 0) return null;
  return candidates[Math.floor(random() * candidates.length)].text;
}

const FALLBACK_GLOBAL_COOLDOWN_MS = 25_000;

export function fallbackDelayMs(frame: number, totalFrames: number, pointDiff: number): number {
  if (frame >= 0.9 * totalFrames) return 8_000;
  if (Math.abs(pointDiff) <= 5) return 12_000;
  if (Math.abs(pointDiff) >= 15) return 30_000;
  return 12_000;
}

export function canEmitFallback(
  lastMessageAt: number,
  lastFallbackAt: number,
  now: number,
  frame: number,
  totalFrames: number,
  pointDiff: number,
): boolean {
  return (
    now - lastMessageAt >= fallbackDelayMs(frame, totalFrames, pointDiff) &&
    (lastFallbackAt === 0 || now - lastFallbackAt >= FALLBACK_GLOBAL_COOLDOWN_MS)
  );
}

function getNumericData(data: Record<string, unknown>, key: string): number | undefined {
  const value = data[key];
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function buildGameStats({
  events,
  frame,
  players,
  teams,
}: {
  events: SimulationEvent[];
  frame: SimulationFrame;
  players: SimulationPlayer[];
  teams: { home: SimulationTeam; away: SimulationTeam };
}): GameStats {
  const teamNameById = new Map([
    [teams.home.teamId, teams.home.abbreviation],
    [teams.away.teamId, teams.away.abbreviation],
  ]);
  const playerNameById = new Map(players.map((player) => [player.playerId, player.name]));
  const playerTeamIds = Object.fromEntries(players.map((player) => [player.playerId, player.teamId]));
  const teamFouls: Record<string, number> = {
    [teams.home.teamId]: 0,
    [teams.away.teamId]: 0,
  };
  const playerPoints: Record<string, number> = {};
  const playerFouls: Record<string, number> = {};

  for (const event of events) {
    if (event.iteration > frame.iteration) continue;

    const teamId = event.teamId ?? '';
    const playerId = event.playerId ?? '';
    if (event.type === 'foul' && teamId) {
      teamFouls[teamId] = (teamFouls[teamId] ?? 0) + 1;
      if (playerId) playerFouls[playerId] = (playerFouls[playerId] ?? 0) + 1;
    }

    if (event.type === 'shot_made' && playerId) {
      const points = getNumericData(event.data, 'pointsScored');
      if (points !== undefined) playerPoints[playerId] = (playerPoints[playerId] ?? 0) + points;
    }
  }

  return {
    score: { home: frame.score.home, away: frame.score.away },
    teamIds: { home: teams.home.teamId, away: teams.away.teamId },
    teamNames: Object.fromEntries(teamNameById),
    teamFouls,
    playerNames: Object.fromEntries(playerNameById),
    playerTeamIds,
    playerPoints,
    playerFouls,
  };
}

function mapStatsToNames(stats: Record<string, number>, names: Record<string, string>): Record<string, number> {
  return Object.fromEntries(
    Object.entries(stats).flatMap(([id, value]) => {
      const name = names[id];
      return name ? [[name, value]] : [];
    }),
  );
}

export function buildCommentarySnapshot({
  events,
  frame,
  previousFrame = null,
  previousTopFact = null,
  totalFrames,
  players,
  teams,
}: {
  events: SimulationEvent[];
  frame: SimulationFrame;
  previousFrame?: SimulationFrame | null;
  previousTopFact?: CommentaryFact | null;
  totalFrames: number;
  players: SimulationPlayer[];
  teams: { home: SimulationTeam; away: SimulationTeam };
}): CommentarySnapshot {
  const playerNameById = new Map(players.map((player) => [player.playerId, player.name]));
  const playerTeamById = new Map(players.map((player) => [player.playerId, player.teamId]));
  const teamNameById = new Map([
    [teams.home.teamId, teams.home.abbreviation],
    [teams.away.teamId, teams.away.abbreviation],
  ]);
  const currentEvents = events.filter((event) => event.iteration <= frame.iteration);
  const recentEvents = currentEvents.slice(-RECENT_EVENT_WINDOW_SIZE).map((event) => {
    const isStealTurnover = event.type === 'turnover' && Boolean(event.targetPlayerId);
    const isIntercept = event.type === 'pass_intercepted' && Boolean(event.targetPlayerId);
    const mappedType = isStealTurnover ? 'Steal' : (eventTypeLabels[event.type] ?? event.type);
    const points = getNumericData(event.data, 'pointsScored');

    if (isStealTurnover || isIntercept) {
      const defenderId = event.targetPlayerId ?? '';
      const victimName = playerNameById.get(event.playerId ?? '');
      const defenderTeamId = playerTeamById.get(defenderId) ?? event.teamId ?? '';
      return {
        f: event.iteration,
        ty: mappedType,
        p: playerNameById.get(defenderId) ?? '',
        tm: teamNameById.get(defenderTeamId) ?? '',
        ...(victimName ? { d: `from ${victimName}` } : {}),
      };
    }

    let detail: string | undefined;
    if (event.type === 'shot_made' && event.targetPlayerId) {
      const assister = playerNameById.get(event.targetPlayerId);
      if (assister) detail = `ast ${assister}`;
    } else if (event.type === 'rebound' && typeof event.data.reboundType === 'string') {
      detail = event.data.reboundType;
    }

    return {
      f: event.iteration,
      ty: mappedType,
      p: playerNameById.get(event.playerId ?? '') ?? '',
      tm: teamNameById.get(event.teamId ?? '') ?? '',
      ...(points === undefined ? {} : { pts: points }),
      ...(detail ? { d: detail } : {}),
    };
  });

  const statsNow = buildGameStats({ events, frame, players, teams });
  const previousStats = previousFrame ? buildGameStats({ events, frame: previousFrame, players, teams }) : null;
  const facts: readonly CommentaryFact[] = factExtractor.extract(
    events,
    frame.iteration,
    totalFrames,
    statsNow,
    previousStats,
    previousTopFact,
  );
  return {
    f: frame.iteration,
    tf: totalFrames,
    ev: recentEvents,
    st: {
      sc: { h: frame.score.home, a: frame.score.away },
      teams: { h: teams.home.name, a: teams.away.name },
      tf: mapStatsToNames(statsNow.teamFouls, Object.fromEntries(teamNameById)),
      pp: mapStatsToNames(statsNow.playerPoints, Object.fromEntries(playerNameById)),
      pf: mapStatsToNames(statsNow.playerFouls, Object.fromEntries(playerNameById)),
    },
    facts,
    topFact: facts[0] ?? null,
  };
}

export function buildMatchCommentarySnapshots(simulation: SimulationResponse): CommentarySnapshot[] {
  factExtractor.reset();
  const framesByIteration = new Map(simulation.frames.map((frame) => [frame.iteration, frame]));
  const significantFrames = [
    ...new Set(
      simulation.events
        .filter((event) => SIGNIFICANT_COMMENTARY_EVENTS.has(event.type))
        .map((event) => event.iteration),
    ),
  ].sort((first, second) => first - second);
  const totalFrames = Math.max(1, simulation.frames.length - 1);
  const eventFrames = sampleCommentaryFrames(significantFrames, totalFrames);
  const snapshots: CommentarySnapshot[] = [];
  let previousTopFact: CommentaryFact | null = null;
  let previousSampledFrame: SimulationFrame | null = null;
  for (const iteration of eventFrames) {
    const frame = framesByIteration.get(iteration);
    if (!frame) continue;

    const snapshot = buildCommentarySnapshot({
      events: simulation.events,
      frame,
      previousFrame: previousSampledFrame ?? framesByIteration.get(iteration - 1) ?? null,
      previousTopFact,
      totalFrames,
      players: simulation.players,
      teams: simulation.teams,
    });
    snapshots.push(snapshot);
    previousTopFact = snapshot.topFact;
    previousSampledFrame = frame;
  }
  return snapshots;
}
