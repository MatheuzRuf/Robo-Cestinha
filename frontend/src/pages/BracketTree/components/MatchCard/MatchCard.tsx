import { BarChart3, FastForward, Play, RotateCcw } from 'lucide-react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../../../../components/Button';
import { NbaImage } from '../../../../components/NbaImage';
import { useTranslation } from '../../../../lib/i18n/i18n';
import {
  resetMatchPlaybackPosition,
  type MatchPlaybackContext,
  type MatchPlaybackProgress,
} from '../../../../lib/storage/matchPlaybackProgress';
import type { LegendsMode } from '../../../../stores/bracketStore';
import styles from './MatchCard.module.css';

interface MatchTeam {
  id: string;
  name: string;
  abbreviation?: string | null;
  nba_team_id?: number | null;
}

interface MatchCardProps {
  matchNumber: string;
  matchId: string | null;
  userTeamId: string | null;
  status: string | null;
  winnerTeamId: string | null;
  playbackContext: MatchPlaybackContext | null;
  playbackProgress: MatchPlaybackProgress | null;
  homeScore: number | null;
  awayScore: number | null;
  teams: readonly [MatchTeam | null, MatchTeam | null];
  legendsModes: Partial<Record<'home' | 'away', LegendsMode>>;
  isSimulating: boolean;
  onCycleLegendsMode: (side: 'home' | 'away') => void;
  onQuickSimulate: () => void;
  tbdLabel: string;
}

export function MatchCard({
  matchNumber,
  matchId,
  userTeamId,
  status,
  winnerTeamId,
  playbackContext,
  playbackProgress,
  homeScore,
  awayScore,
  teams,
  legendsModes,
  isSimulating,
  onCycleLegendsMode,
  onQuickSimulate,
  tbdLabel,
}: MatchCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const scores = matchId ? [homeScore ?? null, awayScore ?? null] : [null, null];
  const hasBothTeams = Boolean(teams[0] && teams[1]);
  const isFinished = status === 'finished';
  const isReady = status === 'ready';
  const canPlay = Boolean(matchId && hasBothTeams && (isReady || isFinished));
  const hasWatched = playbackProgress?.hasWatched ?? false;
  const action =
    playbackProgress &&
    ((!playbackProgress.isComplete && (!playbackProgress.hasSkippedFrames || hasWatched)) || !hasWatched)
      ? 'resume'
      : isFinished
        ? hasWatched
          ? 'replay'
          : 'watch'
        : hasWatched
          ? 'replay'
          : isReady
            ? 'watch'
            : null;

  const openMatch = () => {
    if (!matchId) return;
    if (
      playbackContext &&
      action === 'resume' &&
      playbackProgress &&
      !hasWatched &&
      (playbackProgress.hasSkippedFrames || playbackProgress.isComplete)
    ) {
      resetMatchPlaybackPosition(playbackContext);
    }
    if (playbackContext && (action === 'replay' || action === 'watch')) {
      resetMatchPlaybackPosition(playbackContext);
    }
    navigate(`/matches/${matchId}`);
  };

  return (
    <article className={`${styles.card} ${isFinished ? styles.cardFinished : ''}`}>
      <div className={styles.cardHeader}>
        <span className={styles.matchNumber}>{matchNumber}</span>
        {isFinished ? <span className={styles.statusTag}>{t('match_broadcast.clock.final')}</span> : null}
      </div>

      <div className={styles.teams}>
        {teams.map((team, index) => {
          const isUserTeam = Boolean(team && team.id === userTeamId);
          const isWinner = Boolean(isFinished && team && winnerTeamId && team.id === winnerTeamId);
          const isLoser = Boolean(isFinished && team && winnerTeamId && team.id !== winnerTeamId);
          const score = scores[index];
          const side = index === 0 ? 'home' : 'away';
          const legendsMode = legendsModes[side] ?? 'heuristic';
          const isLegends = legendsMode !== 'heuristic';

          return (
            <div
              key={team?.id ?? index}
              className={`${styles.teamRow} ${isWinner ? styles.teamWinner : ''} ${isLoser ? styles.teamLoser : ''}`.trim()}
            >
              {team ? (
                <span className={styles.teamMain}>
                  <NbaImage
                    kind="team"
                    nbaId={team.nba_team_id}
                    alt={`${team.name} logo`}
                    fallback={team.abbreviation ?? team.name}
                    className={styles.teamLogo}
                  />
                  <span className={isUserTeam ? styles.teamNameHighlight : styles.teamName}>
                    {team.name}
                    {isUserTeam ? ' ★' : ''}
                  </span>
                </span>
              ) : (
                <span className={styles.emptyTeam}>{tbdLabel}</span>
              )}

              <span className={styles.teamRight}>
                {team && hasBothTeams && isReady && matchId ? (
                  <button
                    type="button"
                    className={`${styles.legendsButton} ${isLegends ? styles.legendsButtonActive : ''}`}
                    aria-pressed={isLegends}
                    disabled={isSimulating}
                    aria-label={t(
                      legendsMode === 'heuristic'
                        ? 'bracket_tree.legends.enable_ev_for'
                        : legendsMode === 'legends_ev'
                          ? 'bracket_tree.legends.switch_to_rl_for'
                          : 'bracket_tree.legends.disable_for',
                      { team: team.name },
                    )}
                    onClick={() => onCycleLegendsMode(side)}
                  >
                    {t(
                      legendsMode === 'heuristic'
                        ? 'bracket_tree.legends.label'
                        : `bracket_tree.legends.${legendsMode}_label`,
                    )}
                  </button>
                ) : null}
                {score != null ? (
                  <span className={`${styles.score} ${isWinner ? styles.scoreWinner : ''}`.trim()}>{score}</span>
                ) : null}
              </span>
            </div>
          );
        })}
      </div>

      {canPlay && matchId && action ? (
        <div className={styles.actions}>
          {isFinished ? (
            <>
              <Button
                variant="primary"
                size="sm"
                icon={<BarChart3 size={13} aria-hidden="true" />}
                onClick={() => navigate(`/matches/${matchId}/stats`)}
              >
                {t('bracket_tree.actions.stats')}
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={
                  action === 'replay' ? (
                    <RotateCcw size={13} aria-hidden="true" />
                  ) : (
                    <Play size={13} aria-hidden="true" />
                  )
                }
                onClick={openMatch}
              >
                {t(`bracket_tree.actions.${action}`)}
              </Button>
            </>
          ) : (
            <>
              <Button
                variant="primary"
                size="sm"
                icon={<Play size={13} aria-hidden="true" />}
                onClick={openMatch}
                disabled={isSimulating}
              >
                {t(`bracket_tree.actions.${action}`)}
              </Button>
              <Button
                variant="outline"
                size="sm"
                icon={<FastForward size={13} aria-hidden="true" />}
                onClick={onQuickSimulate}
                disabled={isSimulating}
              >
                {t(isSimulating ? 'bracket_tree.actions.simulating' : 'bracket_tree.actions.simulate')}
              </Button>
            </>
          )}
        </div>
      ) : null}
    </article>
  );
}
