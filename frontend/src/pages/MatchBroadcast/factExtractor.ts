import type { SimulationEvent } from '../../types/matchBroadcast';

export type CommentaryFactKind =
  'endgame' | 'milestone' | 'lead' | 'run' | 'close' | 'hot' | 'top' | 'foulTrouble' | 'cold' | 'blowout';

export interface CommentaryFact {
  kind: CommentaryFactKind;
  text: string;
}

export interface GameStats {
  score: { home: number; away: number };
  teamIds: { home: string; away: string };
  teamNames: Record<string, string>;
  teamFouls: Record<string, number>;
  playerNames: Record<string, string>;
  playerTeamIds: Record<string, string>;
  playerPoints: Record<string, number>;
  playerFouls: Record<string, number>;
}

interface ValidEvent {
  frame: number;
  sequence: number;
  type: string;
  teamId: string;
  playerId: string;
  points: number;
}

interface RankedFact extends CommentaryFact {
  priority: number;
  magnitude: number;
  ruleOrder: number;
  key: string;
}

const GAME_DURATION_SECONDS = 48 * 60;
const ONE_SHOT_FACT_KINDS = new Set<CommentaryFactKind>(['top', 'foulTrouble']);
const COOLDOWN_SECONDS: Partial<Record<CommentaryFactKind, number>> = {
  cold: 15,
  close: 15,
  run: 15,
  lead: 15,
  hot: 12,
  top: 20,
  endgame: 20,
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function isStringRecord(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((item) => typeof item === 'string');
}

function isNumberRecord(value: unknown): value is Record<string, number> {
  return isRecord(value) && Object.values(value).every((item) => finiteNumber(item) !== undefined);
}

function isGameStats(value: unknown): value is GameStats {
  if (!isRecord(value) || !isRecord(value.score) || !isRecord(value.teamIds)) return false;
  return (
    finiteNumber(value.score.home) !== undefined &&
    finiteNumber(value.score.away) !== undefined &&
    typeof value.teamIds.home === 'string' &&
    typeof value.teamIds.away === 'string' &&
    isStringRecord(value.teamNames) &&
    isNumberRecord(value.teamFouls) &&
    isStringRecord(value.playerNames) &&
    isStringRecord(value.playerTeamIds) &&
    isNumberRecord(value.playerPoints) &&
    isNumberRecord(value.playerFouls)
  );
}

function asciiPhrase(value: string): string {
  const ascii = value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\x20-\x7e]/g, '')
    .replace(/["']/g, '')
    .trim();
  if (ascii.length <= 60) return ascii;
  return `${ascii.slice(0, 57).trimEnd()}...`;
}

function printableName(name: string | undefined, fallback: string): string {
  const ascii = asciiPhrase(name?.trim() || fallback);
  if (!ascii) return fallback;
  return ascii.length > 24 ? `${ascii.slice(0, 21).trimEnd()}...` : ascii;
}

export class FactExtractor {
  static readonly RECENT_WINDOW_FRAMES = 15;
  static readonly MIN_RUN_POINTS = 6;
  static readonly STREAK_ATTEMPTS = 4;
  static readonly MIN_HOT_MAKES = 3;
  static readonly MIN_COLD_FRAMES = 12;
  static readonly MIN_PLAYER_FOULS = 4;
  static readonly MIN_TEAM_FOULS = 5;
  static readonly MIN_LEAD_CHANGES = 3;
  static readonly MIN_TIES = 2;
  static readonly MAX_CLOSE_MARGIN = 5;
  static readonly MIN_BLOWOUT_MARGIN = 20;
  static readonly ENDGAME_PERCENT = 0.9;
  static readonly MAX_FACTS = 6;

  private static readonly PRIORITY: Record<CommentaryFactKind, number> = {
    endgame: 0,
    milestone: 1,
    lead: 2,
    run: 3,
    close: 4,
    hot: 5,
    top: 6,
    foulTrouble: 7,
    cold: 8,
    blowout: 9,
  };

  private static readonly PLAYER_MILESTONES = [10, 15, 20, 25, 30];
  private static readonly TEAM_MILESTONES = [50, 75, 100];
  private lastEmittedFrame: Partial<Record<CommentaryFactKind, number>> = {};
  private lastColdFrameByTeam = new Map<string, number>();
  private emittedMilestones = new Set<string>();
  private emittedFacts = new Set<string>();
  private lastObservedFrame: number | null = null;

  reset(): void {
    this.lastEmittedFrame = {};
    this.lastColdFrameByTeam.clear();
    this.emittedMilestones.clear();
    this.emittedFacts.clear();
    this.lastObservedFrame = null;
  }

  extract(
    fullHistory: readonly SimulationEvent[],
    currentFrame: number,
    totalFrames: number,
    statsNow: GameStats,
    previousStats: GameStats | null = null,
    previousTopFact: CommentaryFact | null = null,
  ): readonly CommentaryFact[] {
    if (
      !Array.isArray(fullHistory) ||
      !Number.isFinite(currentFrame) ||
      !Number.isFinite(totalFrames) ||
      currentFrame < 0 ||
      totalFrames < 1 ||
      !isGameStats(statsNow)
    ) {
      return [];
    }

    if (this.lastObservedFrame !== null && currentFrame < this.lastObservedFrame) {
      this.reset();
    }
    this.lastObservedFrame = currentFrame;

    const events = this.validEvents(fullHistory, currentFrame);
    const candidates: RankedFact[] = [];
    let ruleOrder = 0;
    const add = (kind: CommentaryFactKind, text: string, magnitude: number, subject = '') => {
      const cleanText = asciiPhrase(text);
      if (!cleanText) return;
      candidates.push({
        kind,
        text: cleanText,
        priority: FactExtractor.PRIORITY[kind],
        magnitude,
        ruleOrder: ruleOrder++,
        key: `${kind}:${subject}`,
      });
    };

    const windowStart = currentFrame - FactExtractor.RECENT_WINDOW_FRAMES;
    const recentEvents = events.filter((event) => event.frame > windowStart);
    const teamIds = this.teamIds(statsNow);
    const knownTeamIds = new Set(teamIds);
    const scoreEvents = events.filter(
      (event) => event.type === 'shot_made' && event.points > 0 && knownTeamIds.has(event.teamId),
    );
    const scoreByTeam = this.scoreByTeam(statsNow);
    const margin = Math.abs(statsNow.score.home - statsNow.score.away);
    const previous = previousStats !== null && isGameStats(previousStats) ? previousStats : null;

    if (previous) {
      for (const [playerId, points] of Object.entries(statsNow.playerPoints)) {
        const previousPoints = previous.playerPoints[playerId] ?? 0;
        const milestone = FactExtractor.PLAYER_MILESTONES.filter(
          (threshold) => previousPoints < threshold && points >= threshold,
        ).at(-1);
        if (milestone !== undefined) {
          add('milestone', `${this.playerName(statsNow, playerId)} just hit ${milestone}`, milestone, playerId);
        }
      }

      for (const [teamId, points] of Object.entries(scoreByTeam)) {
        const previousPoints = this.scoreByTeam(previous)[teamId] ?? 0;
        const milestone = FactExtractor.TEAM_MILESTONES.filter(
          (threshold) => previousPoints < threshold && points >= threshold,
        ).at(-1);
        if (milestone !== undefined) {
          add('milestone', `${this.teamName(statsNow, teamId)} just hit ${milestone}`, milestone, teamId);
        }
      }
    }

    const playerTotals = Object.entries(statsNow.playerPoints)
      .filter((entry): entry is [string, number] => typeof entry[1] === 'number' && entry[1] > 0)
      .sort(
        ([firstId, firstPoints], [secondId, secondPoints]) =>
          secondPoints - firstPoints || firstId.localeCompare(secondId),
      );
    const topPlayer = playerTotals[0];
    const secondPlacePoints = playerTotals[1]?.[1] ?? 0;
    if (topPlayer && topPlayer[1] >= 15 && topPlayer[1] - secondPlacePoints >= 5) {
      add('top', `${this.playerName(statsNow, topPlayer[0])} leads all scorers`, topPlayer[1], topPlayer[0]);
    }

    const lastScore = scoreEvents.at(-1);
    if (lastScore && lastScore.frame > windowStart) {
      let unansweredPoints = 0;
      for (let index = scoreEvents.length - 1; index >= 0; index -= 1) {
        const event = scoreEvents[index];
        if (event.teamId !== lastScore.teamId) break;
        unansweredPoints += event.points;
      }
      if (unansweredPoints >= FactExtractor.MIN_RUN_POINTS) {
        add(
          'run',
          `${this.teamName(statsNow, lastScore.teamId)} on a ${unansweredPoints}-point run`,
          unansweredPoints,
          lastScore.teamId,
        );
      }
    }

    const playerAttempts = this.getPlayerAttempts(recentEvents);
    const hotPlayer = [...playerAttempts.entries()]
      .map(([playerId, attempts]) => {
        const lastAttempts = attempts.slice(-FactExtractor.STREAK_ATTEMPTS);
        return {
          playerId,
          attempts: lastAttempts.length,
          makes: lastAttempts.filter((attempt) => attempt.made).length,
        };
      })
      .filter(
        ({ attempts, makes }) => attempts === FactExtractor.STREAK_ATTEMPTS && makes >= FactExtractor.MIN_HOT_MAKES,
      )
      .sort((first, second) => second.makes - first.makes || first.playerId.localeCompare(second.playerId))[0];
    if (hotPlayer) {
      add('hot', `${this.playerName(statsNow, hotPlayer.playerId)} is heating up`, hotPlayer.makes, hotPlayer.playerId);
    }

    const leadFacts = this.leadMetrics(scoreEvents, windowStart, statsNow);
    if (leadFacts.changes >= FactExtractor.MIN_LEAD_CHANGES) {
      add('lead', `${this.numberWord(leadFacts.changes)} lead changes lately`, leadFacts.changes);
    } else if (leadFacts.ties >= FactExtractor.MIN_TIES) {
      add('lead', `${this.numberWord(leadFacts.ties)} ties lately`, leadFacts.ties);
    }

    for (const [playerId, fouls] of Object.entries(statsNow.playerFouls)) {
      if (fouls >= FactExtractor.MIN_PLAYER_FOULS) {
        add('foulTrouble', `${this.playerName(statsNow, playerId)} is in foul trouble`, fouls, playerId);
      }
    }
    for (const [teamId, fouls] of Object.entries(statsNow.teamFouls)) {
      if (fouls >= FactExtractor.MIN_TEAM_FOULS) {
        add('foulTrouble', `${this.teamName(statsNow, teamId)} is in foul trouble`, fouls, teamId);
      }
    }

    if (currentFrame > FactExtractor.MIN_COLD_FRAMES) {
      for (const teamId of teamIds) {
        const lastTeamScore = [...scoreEvents].reverse().find((event) => event.teamId === teamId);
        const framesWithoutPoints = currentFrame - (lastTeamScore?.frame ?? 0);
        const lastColdFrame = this.lastColdFrameByTeam.get(teamId);
        if (
          framesWithoutPoints >= FactExtractor.MIN_COLD_FRAMES &&
          (lastColdFrame === undefined || (lastTeamScore?.frame ?? 0) > lastColdFrame)
        ) {
          const minutes = Math.max(1, Math.round(((framesWithoutPoints / totalFrames) * GAME_DURATION_SECONDS) / 60));
          add(
            'cold',
            `${this.teamName(statsNow, teamId)} ice cold, no points in ~${minutes} minutes`,
            framesWithoutPoints,
            teamId,
          );
        }
      }
    }

    if (currentFrame / totalFrames >= 0.5 && margin <= FactExtractor.MAX_CLOSE_MARGIN) {
      const phase = phaseForFrame(currentFrame, totalFrames);
      const possessionCount = margin <= 3 ? 'one-possession' : 'two-possession';
      add('close', `${possessionCount} game, ${phase}`, -margin);
    }

    if (margin >= FactExtractor.MIN_BLOWOUT_MARGIN) {
      const leaderId = statsNow.score.home > statsNow.score.away ? statsNow.teamIds.home : statsNow.teamIds.away;
      add('blowout', `${this.teamName(statsNow, leaderId)} up by ${margin} points`, margin, leaderId);
    }

    if (currentFrame / totalFrames >= FactExtractor.ENDGAME_PERCENT) {
      add('endgame', `Crunch time, ${timeLeftForFrame(currentFrame, totalFrames)}`, currentFrame / totalFrames);
    }

    const selected = candidates
      .filter((fact) => fact.text !== previousTopFact?.text)
      .filter((fact) => !ONE_SHOT_FACT_KINDS.has(fact.kind) || !this.emittedFacts.has(fact.key))
      .filter((fact) => this.isOutsideCooldown(fact.kind, currentFrame, totalFrames))
      .filter((fact) => fact.kind !== 'milestone' || !this.emittedMilestones.has(fact.text))
      .sort(
        (first, second) =>
          first.priority - second.priority || second.magnitude - first.magnitude || first.ruleOrder - second.ruleOrder,
      )
      .slice(0, FactExtractor.MAX_FACTS);
    for (const fact of selected) {
      if (ONE_SHOT_FACT_KINDS.has(fact.kind)) this.emittedFacts.add(fact.key);
      this.lastEmittedFrame[fact.kind] = currentFrame;
      if (fact.kind === 'milestone') this.emittedMilestones.add(fact.text);
      if (fact.kind === 'cold') {
        const team = teamIds.find((teamId) => fact.text.startsWith(this.teamName(statsNow, teamId)));
        if (team) this.lastColdFrameByTeam.set(team, currentFrame);
      }
    }
    return selected.map(({ kind, text }) => ({ kind, text }));
  }

  private isOutsideCooldown(kind: CommentaryFactKind, currentFrame: number, totalFrames: number): boolean {
    const lastFrame = this.lastEmittedFrame[kind];
    if (lastFrame === undefined) return true;
    const cooldownSeconds = COOLDOWN_SECONDS[kind];
    if (cooldownSeconds === undefined) return true;
    const cooldownFrames = Math.ceil((cooldownSeconds * totalFrames) / GAME_DURATION_SECONDS);
    return currentFrame - lastFrame >= Math.max(1, cooldownFrames);
  }

  private numberWord(value: number): string {
    const words = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten'];
    return words[value] ?? String(value);
  }

  private validEvents(history: readonly SimulationEvent[], currentFrame: number): ValidEvent[] {
    const events: ValidEvent[] = [];
    for (const rawEvent of history) {
      if (!isRecord(rawEvent)) continue;
      const frame = finiteNumber(rawEvent.iteration);
      const sequence = finiteNumber(rawEvent.sequence);
      const type = rawEvent.type;
      const data = isRecord(rawEvent.data) ? rawEvent.data : {};
      if (
        frame === undefined ||
        frame < 0 ||
        frame > currentFrame ||
        sequence === undefined ||
        typeof type !== 'string'
      ) {
        continue;
      }

      const points = finiteNumber(data.pointsScored) ?? 0;
      const teamId = typeof rawEvent.teamId === 'string' ? rawEvent.teamId : '';
      if (
        (type === 'shot_made' && (!teamId || points <= 0)) ||
        (['shot_attempted', 'shot_missed', 'turnover'].includes(type) && !teamId)
      ) {
        continue;
      }
      events.push({
        frame,
        sequence,
        type,
        teamId,
        playerId: typeof rawEvent.playerId === 'string' ? rawEvent.playerId : '',
        points,
      });
    }
    return events.sort((first, second) => first.frame - second.frame || first.sequence - second.sequence);
  }

  private getPlayerAttempts(events: readonly ValidEvent[]): Map<string, { made: boolean }[]> {
    const attempts = new Map<string, { made: boolean }[]>();
    for (let index = 0; index < events.length; index += 1) {
      const event = events[index];
      if (event.type !== 'shot_attempted' || !event.playerId) continue;
      const result = events[index + 1];
      if (
        !result ||
        !['shot_made', 'shot_missed'].includes(result.type) ||
        result.frame !== event.frame ||
        result.teamId !== event.teamId ||
        result.playerId !== event.playerId
      ) {
        continue;
      }

      const playerAttempts = attempts.get(event.playerId) ?? [];
      playerAttempts.push({ made: result.type === 'shot_made' });
      attempts.set(event.playerId, playerAttempts);
    }
    return attempts;
  }

  private leadMetrics(
    scoreEvents: readonly ValidEvent[],
    windowStart: number,
    stats: GameStats,
  ): { changes: number; ties: number } {
    const { home, away } = stats.teamIds;
    if (!home || !away) return { changes: 0, ties: 0 };
    const runningScore: Record<string, number> = { [home]: 0, [away]: 0 };
    let previousLeader = '';
    let previousMargin = 0;
    let changes = 0;
    let ties = 0;
    for (const event of scoreEvents) {
      if (event.teamId !== home && event.teamId !== away) continue;
      runningScore[event.teamId] += event.points;
      const margin = runningScore[home] - runningScore[away];
      if (event.frame > windowStart) {
        const leader = margin === 0 ? '' : margin > 0 ? home : away;
        if (margin === 0 && previousMargin !== 0) ties += 1;
        if (leader && previousLeader && leader !== previousLeader) changes += 1;
        if (leader) previousLeader = leader;
      } else {
        previousLeader = margin === 0 ? '' : margin > 0 ? home : away;
      }
      previousMargin = margin;
    }
    return { changes, ties };
  }

  private scoreByTeam(stats: GameStats): Record<string, number> {
    return {
      [stats.teamIds.home]: stats.score.home,
      [stats.teamIds.away]: stats.score.away,
    };
  }

  private teamIds(stats: GameStats): string[] {
    return [stats.teamIds.home, stats.teamIds.away].filter(Boolean);
  }

  private teamName(stats: GameStats, teamId: string): string {
    return printableName(stats.teamNames[teamId], teamId || 'Team');
  }

  private playerName(stats: GameStats, playerId: string): string {
    return printableName(stats.playerNames[playerId], 'Player');
  }
}

export function phaseForFrame(frame: number, totalFrames: number): string {
  if (!Number.isFinite(frame) || !Number.isFinite(totalFrames) || totalFrames <= 0) return 'first quarter';
  const progress = Math.min(1, Math.max(0, frame / totalFrames));
  if (progress >= 0.9) return 'crunch time';
  const quarterIndex = Math.min(3, Math.floor(progress * 4));
  return ['first quarter', 'second quarter', 'third quarter', 'fourth quarter'][quarterIndex] ?? 'fourth quarter';
}

export function timeLeftForFrame(frame: number, totalFrames: number): string {
  if (!Number.isFinite(frame) || !Number.isFinite(totalFrames) || totalFrames <= 0) return 'about 48 minutes left';
  const remainingSeconds = Math.max(0, ((totalFrames - frame) / totalFrames) * GAME_DURATION_SECONDS);
  if (remainingSeconds <= 10) return 'final seconds';
  const remainingMinutes = Math.round(remainingSeconds / 60);
  if (remainingMinutes <= 1) return 'about 1 minute left';
  if (remainingSeconds < 120) return 'under 2 minutes left';
  return `about ${remainingMinutes} minutes left`;
}
