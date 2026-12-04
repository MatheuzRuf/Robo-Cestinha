import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '../../components/Button';
import { TrophyShowcase } from '../../components/TrophyShowcase';
import { useTranslation } from '../../lib/i18n/i18n';
import { getMatchPlaybackProgress } from '../../lib/storage/matchPlaybackProgress';
import { simulationService } from '../../services/simulationService';
import { getLegendsPolicies, useBracketStore } from '../../stores/bracketStore';
import { useSessionStore } from '../../stores/sessionStore';
import type { SimulationResponse } from '../../types/matchBroadcast';
import { VictoryOverlay } from '../MatchBroadcast/components/VictoryOverlay/VictoryOverlay';
import {
  getCompletedTournamentMatch,
  getTournamentOutcomeForSimulation,
  hasSeenTournamentOutcome,
  markTournamentOutcomeSeen,
  type TournamentOutcome,
  type TournamentStats,
} from '../MatchBroadcast/tournamentCelebration';
import { deriveMatchStats, deriveMatchTrophies } from '../MatchStats/stats';
import { RoundColumn } from './components/RoundColumn/RoundColumn';
import styles from './BracketTree.module.css';

const DEFAULT_ITERATIONS_LIMIT = 1000;
const roundTitleKeys = ['quarterfinals', 'semifinals', 'final'] as const;
const matchLabels = ['QF', 'SF', 'F'] as const;
const NO_LEGENDS_MODES: Partial<
  Record<'home' | 'away', 'heuristic' | 'legends_ev' | 'legends_rl'>
> = {};

interface TournamentResult {
  stats: TournamentStats;
  outcome: TournamentOutcome;
}

export default function BracketTree() {
  const { t } = useTranslation();
  const activeSession = useSessionStore(
    (state) => state.recentSessions.find((session) => session.sessionHash === state.activeSessionHash) ?? null,
  );
  const bracket = useBracketStore((state) => state.bracket);
  const status = useBracketStore((state) => state.status);
  const isGenerating = useBracketStore((state) => state.isGenerating);
  const errorKey = useBracketStore((state) => state.errorKey);
  const loadBracket = useBracketStore((state) => state.loadBracket);
  const generateBracket = useBracketStore((state) => state.generateBracket);
  const resetBracket = useBracketStore((state) => state.reset);
  const legendsModesBySessionHash = useBracketStore((state) => state.legendsModesBySessionHash);
  const cycleLegendsMode = useBracketStore((state) => state.cycleLegendsMode);
  const [simulatingMatchIds, setSimulatingMatchIds] = useState<Set<string>>(() => new Set());
  const [simulateError, setSimulateError] = useState<string | null>(null);
  const [tournamentResult, setTournamentResult] = useState<TournamentResult | null>(null);
  const tournamentResultRef = useRef(false);
  const tournamentResultLookupRef = useRef<string | null>(null);
  const previousSessionHashRef = useRef(activeSession?.sessionHash ?? null);
  const completedTournamentMatch = useMemo(
    () => getCompletedTournamentMatch({ bracket, playerTeamId: activeSession?.teamId ?? null }),
    [activeSession?.teamId, bracket],
  );

  const showTournamentResult = useCallback((stats: TournamentStats, outcome: TournamentOutcome) => {
    if (!stats.playerTeamId || tournamentResultRef.current) return;
    tournamentResultRef.current = true;
    markTournamentOutcomeSeen(stats.simulation.match.sessionHash, stats.simulation.match.matchId);
    setTournamentResult({ stats, outcome });
  }, []);

  const dismissTournamentResult = useCallback(() => {
    setTournamentResult(null);
  }, []);

  useEffect(() => {
    if (previousSessionHashRef.current === (activeSession?.sessionHash ?? null)) return;
    previousSessionHashRef.current = activeSession?.sessionHash ?? null;
    tournamentResultRef.current = false;
    tournamentResultLookupRef.current = null;
    setTournamentResult(null);
  }, [activeSession?.sessionHash]);

  const tournamentMatchStats = useMemo(
    () => (tournamentResult ? deriveMatchStats(tournamentResult.stats.simulation) : null),
    [tournamentResult],
  );
  const tournamentTrophies = useMemo(
    () =>
      tournamentResult && tournamentMatchStats
        ? deriveMatchTrophies(tournamentResult.stats.simulation, tournamentMatchStats)
        : [],
    [tournamentMatchStats, tournamentResult],
  );

  useEffect(() => {
    if (!activeSession) {
      resetBracket();
      return;
    }

    void loadBracket({ sessionHash: activeSession.sessionHash, userId: activeSession.userId });
  }, [activeSession, loadBracket, resetBracket]);

  useEffect(() => {
    const session = activeSession;
    const playerTeamId = session?.teamId;
    if (
      status !== 'ready' ||
      !session ||
      !playerTeamId ||
      !completedTournamentMatch ||
      tournamentResultRef.current ||
      hasSeenTournamentOutcome(session.sessionHash, completedTournamentMatch.matchId)
    ) {
      return;
    }

    const lookupKey = `${session.sessionHash}:${completedTournamentMatch.matchId}`;
    if (tournamentResultLookupRef.current === lookupKey) return;
    tournamentResultLookupRef.current = lookupKey;

    void simulationService
      .getSimulation({
        matchId: completedTournamentMatch.matchId,
        sessionHash: session.sessionHash,
      })
      .then((simulation) => {
        if (!simulation || useSessionStore.getState().activeSessionHash !== session.sessionHash) return;
        showTournamentResult(
          {
            simulation,
            playerTeamId,
            roundNumber: completedTournamentMatch.roundNumber,
            finalRoundNumber: completedTournamentMatch.finalRoundNumber,
          },
          completedTournamentMatch.outcome,
        );
      })
      .catch(() => {
        if (useSessionStore.getState().activeSessionHash === session.sessionHash) {
          setSimulateError('bracket_tree.errors.simulate_failed');
        }
      });
  }, [activeSession, completedTournamentMatch, showTournamentResult, status]);

  const handleQuickSimulate = useCallback(
    async (
      matchId: string,
      roundNumber: number,
      legendsPolicies: ReturnType<typeof getLegendsPolicies>,
    ) => {
      if (!activeSession) return;
      setSimulateError(null);
      setSimulatingMatchIds((current) => new Set(current).add(matchId));
      let completedTournamentResult: { stats: TournamentStats; outcome: TournamentOutcome } | null = null;
      try {
        const simulation: SimulationResponse = await simulationService.runSimulation({
          matchId,
          sessionHash: activeSession.sessionHash,
          iterations: DEFAULT_ITERATIONS_LIMIT,
          legendsPolicies,
        });
        tournamentResultLookupRef.current = `${activeSession.sessionHash}:${matchId}`;
        await loadBracket({ sessionHash: activeSession.sessionHash, userId: activeSession.userId });
        const finalRoundNumber = bracket?.rounds[bracket.rounds.length - 1]?.round_number ?? null;
        const outcome = getTournamentOutcomeForSimulation({
          simulation,
          playerTeamId: activeSession.teamId,
          roundNumber,
          finalRoundNumber,
        });
        if (activeSession.teamId && outcome && finalRoundNumber !== null) {
          completedTournamentResult = {
            stats: {
              simulation,
              playerTeamId: activeSession.teamId,
              roundNumber,
              finalRoundNumber,
            },
            outcome,
          };
        }
      } catch {
        setSimulateError('bracket_tree.errors.simulate_failed');
        await loadBracket({ sessionHash: activeSession.sessionHash, userId: activeSession.userId });
      } finally {
        setSimulatingMatchIds((current) => {
          const next = new Set(current);
          next.delete(matchId);
          return next;
        });
      }
      if (completedTournamentResult) {
        showTournamentResult(completedTournamentResult.stats, completedTournamentResult.outcome);
      }
    },
    [activeSession, bracket, loadBracket, showTournamentResult],
  );

  const rounds = bracket?.rounds.map((round) => ({
    title: t(`bracket_tree.rounds.${roundTitleKeys[round.round_number] ?? 'final'}`),
    matches: round.matches.map((match) => {
      const modes =
        activeSession && match.match_id
          ? (legendsModesBySessionHash[activeSession.sessionHash]?.[match.match_id] ?? NO_LEGENDS_MODES)
          : NO_LEGENDS_MODES;
      const policies = getLegendsPolicies(modes);
      return {
        matchNumber: `${matchLabels[round.round_number] ?? 'R'}-${match.slot + 1}`,
        matchId: match.match_id,
        userTeamId: activeSession?.teamId ?? null,
        status: match.status ?? null,
        winnerTeamId: match.winner_team_id ?? null,
        playbackContext:
          activeSession && match.match_id
            ? {
                sessionHash: activeSession.sessionHash,
                userId: activeSession.userId,
                matchId: match.match_id,
              }
            : null,
        playbackProgress:
          activeSession && match.match_id
            ? getMatchPlaybackProgress({
                sessionHash: activeSession.sessionHash,
                userId: activeSession.userId,
                matchId: match.match_id,
              })
            : null,
        homeScore: match.home_score ?? null,
        awayScore: match.away_score ?? null,
        teams: [match.home_team, match.away_team] as const,
        legendsModes: modes,
        isSimulating: Boolean(match.match_id && simulatingMatchIds.has(match.match_id)),
        onCycleLegendsMode: (side: 'home' | 'away') => {
          if (activeSession && match.match_id) {
            cycleLegendsMode(activeSession.sessionHash, match.match_id, side);
          }
        },
        onQuickSimulate: () => {
          if (match.match_id) {
            void handleQuickSimulate(match.match_id, round.round_number, policies);
          }
        },
      };
    }),
  }));

  return (
    <main className={styles.page}>
      <header className={styles.header}>
        <h1 className={styles.title}>{t('bracket_tree.title')}</h1>
        {bracket && !bracket.generated && bracket.can_generate && activeSession ? (
          <Button
            variant="primary"
            size="sm"
            onClick={() =>
              void generateBracket({
                sessionHash: activeSession.sessionHash,
                userId: activeSession.userId,
              })
            }
            disabled={isGenerating}
          >
            {t(isGenerating ? 'bracket_tree.generating' : 'bracket_tree.generate')}
          </Button>
        ) : null}
      </header>
      {!activeSession ? (
        <p className={styles.message}>{t('bracket_tree.no_session')}</p>
      ) : (status === 'loading' || status === 'idle') && !bracket ? (
        <p className={styles.message}>{t('bracket_tree.loading')}</p>
      ) : status === 'error' || !bracket ? (
        <p className={styles.message} role="alert">
          {t(errorKey ?? 'bracket_tree.errors.load_failed')}
        </p>
      ) : (
        <>
          {!bracket.generated && !bracket.can_generate ? (
            <p className={styles.message}>{t('bracket_tree.owner_generates')}</p>
          ) : null}
          {errorKey || simulateError ? (
            <p className={styles.error} role="alert">
              {t(simulateError ?? errorKey ?? 'bracket_tree.errors.load_failed')}
            </p>
          ) : null}
          <section className={styles.bracketGrid} aria-label={t('bracket_tree.sections.bracket')}>
            {rounds?.map((round, index) => (
              <RoundColumn key={index} {...round} tbdLabel={t('bracket_tree.tbd')} />
            ))}
          </section>
        </>
      )}
      {tournamentResult ? (
        <VictoryOverlay
          homeTeam={tournamentResult.stats.simulation.teams.home}
          awayTeam={tournamentResult.stats.simulation.teams.away}
          homeScore={tournamentResult.stats.simulation.summary.homeScore}
          awayScore={tournamentResult.stats.simulation.summary.awayScore}
          winnerTeamId={tournamentResult.stats.simulation.summary.winnerTeamId}
          isOvertime={tournamentResult.stats.simulation.simulation.overtimeIterations > 0}
          kind={tournamentResult.outcome.kind}
          playerTeamId={tournamentResult.stats.playerTeamId}
          tournamentHeadline={tournamentResult.outcome.headline}
          trophiesSlot={
            tournamentTrophies.length ? (
              <TrophyShowcase trophies={tournamentTrophies.slice(0, 4)} variant="compact" />
            ) : null
          }
          onDismiss={dismissTournamentResult}
        />
      ) : null}
    </main>
  );
}
