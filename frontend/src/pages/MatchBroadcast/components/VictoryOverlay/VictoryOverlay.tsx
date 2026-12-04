import { useEffect, useLayoutEffect, useMemo, useRef, type CSSProperties, type ReactNode } from 'react';
import { motion } from 'framer-motion';
import { Trophy, X } from 'lucide-react';
import { Button } from '../../../../components/Button';
import { NbaImage } from '../../../../components/NbaImage';
import { useTranslation } from '../../../../lib/i18n/i18n';
import type { SimulationTeam } from '../../../../types/matchBroadcast';
import styles from './VictoryOverlay.module.css';

export type CelebrationKind = 'match-win' | 'tournament-win' | 'tournament-loss';

interface VictoryOverlayProps {
  homeTeam: SimulationTeam;
  awayTeam: SimulationTeam;
  homeScore: number;
  awayScore: number;
  winnerTeamId: string | null;
  isOvertime: boolean;
  kind?: CelebrationKind;
  playerTeamId?: string;
  tournamentHeadline?: 'champions' | 'runner_up' | 'eliminated';
  trophiesSlot?: ReactNode;
  onViewStats?: () => void;
  onReplay?: () => void;
  onBackToBracket?: () => void;
  onDismiss: () => void;
}

const CONFETTI_PIECES = 36;
const GlowWin = 'var(--color-trophy-gold)';
const GlowLoss = 'var(--color-live)';

function confettiPiece(index: number, kind: CelebrationKind) {
  const random = (seed: number) => {
    const value = Math.sin(seed * 12.9898) * 43758.5453;
    return value - Math.floor(value);
  };
  const left = random(index + 1) * 100;
  const delay = random(index + 11) * 700;
  const duration = 1800 + random(index + 21) * 1200;
  const drift = (random(index + 31) - 0.5) * 90;
  const rotation = random(index + 41) * 360;
  const size = 6 + random(index + 51) * 7;
  const palette =
    kind === 'tournament-loss'
      ? ['var(--color-live)', 'var(--color-team-red)', 'var(--color-overlay-text)']
      : kind === 'tournament-win'
        ? ['var(--color-trophy-gold)', 'var(--color-warning)', 'var(--color-overlay-text)']
        : ['var(--color-trophy-gold)', 'var(--color-primary)', 'var(--color-overlay-text)'];
  const color = palette[index % palette.length];

  return {
    left,
    delay,
    duration,
    drift,
    rotation,
    size,
    color,
  };
}

export function VictoryOverlay({
  homeTeam,
  awayTeam,
  homeScore,
  awayScore,
  winnerTeamId,
  isOvertime,
  kind = 'match-win',
  playerTeamId,
  tournamentHeadline,
  trophiesSlot,
  onViewStats,
  onReplay,
  onBackToBracket,
  onDismiss,
}: VictoryOverlayProps) {
  const { t } = useTranslation();
  const matchWinner =
    winnerTeamId === awayTeam.teamId || (winnerTeamId === null && awayScore > homeScore) ? awayTeam : homeTeam;
  const displayTeam =
    kind === 'tournament-loss'
      ? ([homeTeam, awayTeam].find((team) => team.teamId === playerTeamId) ?? matchWinner)
      : matchWinner;
  const isTournamentResult = kind !== 'match-win';
  const glow = kind === 'tournament-loss' ? GlowLoss : GlowWin;
  const accent = kind === 'match-win' ? 'var(--color-primary)' : glow;
  const glowStyle = {
    '--celebration-glow': glow,
    '--celebration-accent': accent,
    '--celebration-wash':
      kind === 'match-win' ? 'rgba(240, 113, 31, 0.18)' : `color-mix(in srgb, ${glow} 18%, transparent)`,
    '--celebration-spotlight':
      kind === 'match-win' ? 'rgba(245, 158, 11, 0.55)' : `color-mix(in srgb, ${glow} 55%, transparent)`,
  } as CSSProperties;
  const confetti = useMemo(
    () => Array.from({ length: CONFETTI_PIECES }, (_, index) => confettiPiece(index, kind)),
    [kind],
  );
  const dismissButtonRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    if (!isTournamentResult) return;

    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dismissButtonRef.current?.focus();
    return () => {
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [isTournamentResult]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onDismiss();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [onDismiss]);

  return (
    <motion.div
      className={`${styles.overlay} ${isTournamentResult ? styles.nonBlocking : ''}`}
      style={glowStyle}
      initial={{ opacity: 0 }}
      animate={{ opacity: 1 }}
      transition={{ duration: 0.25 }}
      role="dialog"
      aria-modal="false"
      aria-label={t(
        isTournamentResult ? 'match_broadcast.victory.tournament_eyebrow' : 'match_broadcast.victory.eyebrow',
      )}
    >
      <div className={styles.confettiLayer} aria-hidden="true">
        {confetti.map((piece, index) => (
          <span
            key={index}
            className={styles.confetti}
            style={
              {
                left: `${piece.left}%`,
                width: `${piece.size}px`,
                height: `${piece.size * 1.6}px`,
                background: piece.color,
                animationDelay: `${piece.delay}ms`,
                animationDuration: `${piece.duration}ms`,
                '--confetti-drift': `${piece.drift}px`,
                '--confetti-rotation': `${piece.rotation}deg`,
              } as CSSProperties
            }
          />
        ))}
      </div>

      <button
        ref={dismissButtonRef}
        type="button"
        className={styles.dismiss}
        onClick={onDismiss}
        aria-label={t(
          isTournamentResult ? 'match_broadcast.victory.dismiss_tournament' : 'match_broadcast.victory.dismiss',
        )}
      >
        <X size={18} aria-hidden="true" />
      </button>

      <motion.div
        className={styles.card}
        initial={{ opacity: 0, scale: 0.94, y: 12 }}
        animate={{ opacity: 1, scale: 1, y: 0 }}
        transition={{ duration: 0.35, delay: 0.05, ease: 'easeOut' }}
      >
        <div className={styles.crest}>
          <span className={styles.spotlight} aria-hidden="true" />
          <Trophy className={styles.trophyIcon} size={40} aria-hidden="true" />
          <NbaImage
            kind="team"
            nbaId={displayTeam.nbaTeamId}
            alt={`${displayTeam.name} logo`}
            fallback={displayTeam.abbreviation}
            className={styles.winnerLogo}
          />
        </div>

        <span className={styles.eyebrow}>
          {t(
            isTournamentResult
              ? 'match_broadcast.victory.tournament_eyebrow'
              : isOvertime
                ? 'match_broadcast.victory.eyebrow_ot'
                : 'match_broadcast.victory.eyebrow',
          )}
        </span>
        <h2 className={styles.headline}>
          {kind === 'match-win'
            ? t('match_broadcast.victory.winner_headline', { team: matchWinner.name })
            : t(`match_broadcast.victory.${tournamentHeadline ?? 'eliminated'}`)}
        </h2>
        {isTournamentResult ? (
          <p className={styles.subtitle}>
            {t('match_broadcast.victory.winner_headline', { team: matchWinner.name })}
          </p>
        ) : null}
        <div className={styles.finalScore}>
          <span className={styles.finalScoreTeam}>{homeTeam.abbreviation}</span>
          <strong>
            {homeScore} — {awayScore}
          </strong>
          <span className={styles.finalScoreTeam}>{awayTeam.abbreviation}</span>
        </div>

        {trophiesSlot ? <div className={styles.trophies}>{trophiesSlot}</div> : null}

        {onViewStats || onReplay || onBackToBracket ? (
          <div className={styles.actions}>
            {onViewStats ? (
              <Button variant="primary" onClick={onViewStats}>
                {t('match_broadcast.victory.view_stats')}
              </Button>
            ) : null}
            {onReplay ? (
              <Button variant="outline" onClick={onReplay}>
                {t('match_broadcast.victory.replay')}
              </Button>
            ) : null}
            {onBackToBracket ? (
              <Button variant="outline" onClick={onBackToBracket}>
                {t('match_broadcast.victory.back_to_bracket')}
              </Button>
            ) : null}
          </div>
        ) : null}
      </motion.div>
    </motion.div>
  );
}
