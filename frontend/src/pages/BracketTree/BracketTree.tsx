import { useCallback, useEffect, useState } from 'react';
import { Button } from '../../components/Button';
import { useTranslation } from '../../lib/i18n/i18n';
import { getMatchPlaybackProgress } from '../../lib/storage/matchPlaybackProgress';
import { simulationService } from '../../services/simulationService';
import { useBracketStore } from '../../stores/bracketStore';
import { useSessionStore } from '../../stores/sessionStore';
import { RoundColumn } from './components/RoundColumn/RoundColumn';
import styles from './BracketTree.module.css';

const DEFAULT_ITERATIONS_LIMIT = 1000;
const roundTitleKeys = ['quarterfinals', 'semifinals', 'final'] as const;
const matchLabels = ['QF', 'SF', 'F'] as const;
const NO_LEGENDS_SIDES: ('home' | 'away')[] = [];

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
  const legendsSidesBySessionHash = useBracketStore((state) => state.legendsSidesBySessionHash);
  const toggleLegendsSide = useBracketStore((state) => state.toggleLegendsSide);
  const [simulatingMatchIds, setSimulatingMatchIds] = useState<Set<string>>(() => new Set());
  const [simulateError, setSimulateError] = useState<string | null>(null);

  useEffect(() => {
    if (!activeSession) {
      resetBracket();
      return;
    }

    void loadBracket({ sessionHash: activeSession.sessionHash, userId: activeSession.userId });
  }, [activeSession, loadBracket, resetBracket]);

  const handleQuickSimulate = useCallback(
    async (matchId: string, legendsSides: readonly ('home' | 'away')[]) => {
      if (!activeSession) return;
      setSimulateError(null);
      setSimulatingMatchIds((current) => new Set(current).add(matchId));
      try {
        await simulationService.runSimulation({
          matchId,
          sessionHash: activeSession.sessionHash,
          iterations: DEFAULT_ITERATIONS_LIMIT,
          legendsSides: [...legendsSides],
        });
        await loadBracket({ sessionHash: activeSession.sessionHash, userId: activeSession.userId });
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
    },
    [activeSession, loadBracket],
  );

  const rounds = bracket?.rounds.map((round) => ({
    title: t(`bracket_tree.rounds.${roundTitleKeys[round.round_number] ?? 'final'}`),
    matches: round.matches.map((match) => {
      const sides =
        activeSession && match.match_id
          ? (legendsSidesBySessionHash[activeSession.sessionHash]?.[match.match_id] ?? NO_LEGENDS_SIDES)
          : NO_LEGENDS_SIDES;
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
        legendsSides: sides,
        isSimulating: Boolean(match.match_id && simulatingMatchIds.has(match.match_id)),
        onToggleLegends: (side: 'home' | 'away') => {
          if (activeSession && match.match_id) {
            toggleLegendsSide(activeSession.sessionHash, match.match_id, side);
          }
        },
        onQuickSimulate: () => {
          if (match.match_id) {
            void handleQuickSimulate(match.match_id, sides);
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
    </main>
  );
}
