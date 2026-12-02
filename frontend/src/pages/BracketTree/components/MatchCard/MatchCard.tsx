import { useNavigate } from 'react-router-dom';
import { Button } from '../../../../components/Button';
import { Card } from '../../../../components/Card';
import { NbaImage } from '../../../../components/NbaImage';
import { useTranslation } from '../../../../lib/i18n/i18n';
import {
  resetMatchPlaybackPosition,
  type MatchPlaybackContext,
  type MatchPlaybackProgress,
} from '../../../../lib/storage/matchPlaybackProgress';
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
  playbackContext: MatchPlaybackContext | null;
  playbackProgress: MatchPlaybackProgress | null;
  homeScore: number | null;
  awayScore: number | null;
  teams: readonly [MatchTeam | null, MatchTeam | null];
  legendsSides: readonly ('home' | 'away')[];
  onToggleLegends: (side: 'home' | 'away') => void;
  tbdLabel: string;
}

export function MatchCard({
  matchNumber,
  matchId,
  userTeamId,
  status,
  playbackContext,
  playbackProgress,
  homeScore,
  awayScore,
  teams,
  legendsSides,
  onToggleLegends,
  tbdLabel,
}: MatchCardProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const scores = matchId ? [homeScore ?? null, awayScore ?? null] : [null, null];
  const hasBothTeams = Boolean(teams[0] && teams[1]);
  const canPlay = Boolean(matchId && hasBothTeams && (status === 'ready' || status === 'finished'));
  const hasWatched = playbackProgress?.hasWatched ?? false;
  const action =
    playbackProgress &&
    ((!playbackProgress.isComplete && (!playbackProgress.hasSkippedFrames || hasWatched)) || !hasWatched)
      ? 'resume'
      : status === 'finished'
        ? hasWatched
          ? 'replay'
          : 'watch'
        : hasWatched
          ? 'replay'
          : status === 'ready'
            ? 'watch'
            : null;
  const inner = (
    <>
      <span className={styles.matchNumber}>{matchNumber}</span>
      <div className={styles.teams}>
        {teams.map((team, index) => {
          const isUserTeam = Boolean(team && team.id === userTeamId);
          const score = scores[index];
          const side = index === 0 ? 'home' : 'away';
          const isLegends = legendsSides.includes(side);
          return (
            <div key={team?.id ?? index} className={styles.team}>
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
                    {isUserTeam ? `${team.name} ★` : team.name}
                  </span>
                </span>
              ) : (
                <span className={styles.emptyTeam}>{tbdLabel}</span>
              )}
              {team && teams[0] && teams[1] && status === 'ready' && matchId ? (
                <button
                  type="button"
                  className={`${styles.legendsButton} ${isLegends ? styles.legendsButtonActive : ''}`}
                  aria-pressed={isLegends}
                  aria-label={t(isLegends ? 'bracket_tree.legends.disable_for' : 'bracket_tree.legends.enable_for', {
                    team: team.name,
                  })}
                  onClick={() => onToggleLegends(side)}
                >
                  {t('bracket_tree.legends.label')}
                </button>
              ) : null}
              {score != null ? <span className={styles.score}>{score}</span> : null}
            </div>
          );
        })}
      </div>
    </>
  );

  return (
    <Card className={styles.card}>
      {inner}
      {canPlay && matchId && action ? (
        <div className={styles.actions}>
          {status === 'finished' ? (
            <Button variant="primary" fullWidth onClick={() => navigate(`/matches/${matchId}/stats`)}>
              {t('bracket_tree.actions.stats')}
            </Button>
          ) : null}
          <Button
            variant="outline"
            fullWidth
            onClick={() => {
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
            }}
          >
            {t(`bracket_tree.actions.${action}`)}
          </Button>
        </div>
      ) : null}
    </Card>
  );
}
