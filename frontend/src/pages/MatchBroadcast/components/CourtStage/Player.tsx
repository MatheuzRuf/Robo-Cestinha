import { motion, useReducedMotion } from 'framer-motion';
import { useId, useState, type CSSProperties } from 'react';
import type { PlayerState } from '../../../../types/game';
import { gameToSvg } from '../../../../config/court';
import { TEAM_COLORS, PLAYER_RADIUS } from '../../../../config/teams';
import { getNbaPlayerHeadshotUrl } from '../../../../lib/nbaImages';
import { useTranslation } from '../../../../lib/i18n/i18n';
import styles from './Player.module.css';

export type StaminaTier = 'high' | 'mid' | 'low';

export interface StaminaStatus {
  tier: StaminaTier;
  color: string;
  value: number;
  percent: number;
}

const STAMINA_HIGH_THRESHOLD = 0.65;
const STAMINA_MID_THRESHOLD = 0.4;
const PLATE_WIDTH = 62;
const PLATE_HEIGHT = 17.5;
const STAMINA_BAR_WIDTH = PLATE_WIDTH - 8;
const STAMINA_BAR_HEIGHT = 2.8;

/**
 * Resolve the stamina tier used by both the gauge bar and the court legend.
 * The mid/low boundary matches the engine's shooting-penalty threshold (0.40).
 */
export function getStaminaStatus(stamina?: number): StaminaStatus | null {
  if (stamina === undefined || stamina === null || !Number.isFinite(stamina)) return null;

  const value = Math.max(0, Math.min(1, stamina));
  const percent = Math.round(value * 100);
  if (value >= STAMINA_HIGH_THRESHOLD) {
    return { tier: 'high', color: 'var(--color-stamina-high)', value, percent };
  }
  if (value >= STAMINA_MID_THRESHOLD) {
    return { tier: 'mid', color: 'var(--color-stamina-mid)', value, percent };
  }
  return { tier: 'low', color: 'var(--color-stamina-low)', value, percent };
}

export const STAMINA_LEGEND_TIERS: { tier: StaminaTier; color: string; range: string }[] = [
  { tier: 'high', color: 'var(--color-stamina-high)', range: '65–100%' },
  { tier: 'mid', color: 'var(--color-stamina-mid)', range: '40–64%' },
  { tier: 'low', color: 'var(--color-stamina-low)', range: '0–39%' },
];

export interface PlayerMotionKeyframes {
  x: number[];
  y: number[];
  times: number[];
}

export function Player({
  player,
  transitionDuration,
  motionDelay = 0,
  isKickoffReset = false,
  motionKeyframes = null,
}: {
  player: PlayerState;
  transitionDuration: number;
  /** Seconds the player waits before starting to move (e.g. to catch a rebound). */
  motionDelay?: number;
  /** True during kickoff formation resets for a smooth ease-in-out glide. */
  isKickoffReset?: boolean;
  /** Optional multi-point SVG keyframe path (e.g. steal reach-in lunge & recoil). */
  motionKeyframes?: PlayerMotionKeyframes | null;
}) {
  const { t } = useTranslation();
  const reduceMotion = useReducedMotion();
  const { cx, cy } = gameToSvg(player.x ?? 0, player.y ?? 0);
  const activeKeyframes = reduceMotion ? null : motionKeyframes;
  const playerAnimate = activeKeyframes ? { x: activeKeyframes.x, y: activeKeyframes.y } : { x: cx, y: cy };
  const playerTransition = activeKeyframes
    ? {
        duration: Math.max(transitionDuration, 0.01),
        ease: 'easeInOut' as const,
        times: activeKeyframes.times,
      }
    : {
        duration: Math.max(transitionDuration - motionDelay, 0.01),
        ease: isKickoffReset ? ('easeInOut' as const) : ('linear' as const),
        delay: motionDelay,
      };
  const nameParts = player.name.trim().split(/\s+/);
  const shortName =
    nameParts.length > 1 ? `${nameParts[0].charAt(0)}. ${nameParts[nameParts.length - 1]}` : player.name.trim();
  const imageUrl = getNbaPlayerHeadshotUrl(player.nbaPlayerId);
  const [imageFailed, setImageFailed] = useState(false);
  const hasImage = imageUrl !== null && !imageFailed;
  const uid = useId().replace(/:/g, '');
  const patternId = `player-headshot-${uid}`;
  const groupStyle = { '--team-color': TEAM_COLORS[player.team] } as CSSProperties;
  const headshotStyle = hasImage ? ({ fill: `url(#${patternId})` } as CSSProperties) : undefined;

  const stamina = getStaminaStatus(player.stamina);
  // Pure SVG viewBox width (never animated via CSS style.width) so bar fill always matches stamina.color 1:1.
  const staminaWidth = stamina ? Math.max(0, Math.min(STAMINA_BAR_WIDTH, STAMINA_BAR_WIDTH * stamina.value)) : 0;
  const plateTop = PLAYER_RADIUS + 4.5;
  const barX = -STAMINA_BAR_WIDTH / 2;
  const barY = plateTop + 12.6;

  return (
    <>
      {hasImage ? (
        <defs>
          <pattern
            id={patternId}
            width="1"
            height="1"
            patternUnits="objectBoundingBox"
            patternContentUnits="objectBoundingBox"
          >
            <rect width="1" height="1" style={{ fill: TEAM_COLORS[player.team] }} />
            <image
              href={imageUrl}
              width="1"
              height="1"
              preserveAspectRatio="xMidYMid slice"
              onError={() => setImageFailed(true)}
            />
          </pattern>
        </defs>
      ) : null}
      <motion.g
        className={styles.playerGroup}
        style={groupStyle}
        initial={{ x: cx, y: cy }}
        animate={playerAnimate}
        transition={playerTransition}
      >
        <title>
          {stamina
            ? t('match_broadcast.stamina.player_tooltip', { player: player.name, percent: stamina.percent })
            : player.name}
        </title>
        <ellipse cx={0} cy={PLAYER_RADIUS + 1} rx={PLAYER_RADIUS * 0.88} ry={3.4} className={styles.groundShadow} />
        <circle cx={0} cy={0} r={PLAYER_RADIUS + 1.8} className={styles.playerRing} />
        <circle cx={0} cy={0} r={PLAYER_RADIUS} className={styles.player} style={headshotStyle} />
        {!hasImage ? (
          <text x={0} y={3.2} textAnchor="middle" className={styles.number}>
            {player.number ?? player.position}
          </text>
        ) : null}
        <rect
          x={-PLATE_WIDTH / 2}
          y={plateTop}
          width={PLATE_WIDTH}
          height={stamina ? PLATE_HEIGHT : 13.5}
          rx={4}
          className={styles.labelBackground}
        />
        <rect
          x={-PLATE_WIDTH / 2}
          y={plateTop}
          width={2.5}
          height={stamina ? PLATE_HEIGHT : 13.5}
          rx={1.25}
          className={styles.labelAccent}
        />
        <text x={1} y={plateTop + 9.4} textAnchor="middle" className={styles.labelText}>
          {shortName}
        </text>
        {stamina ? (
          <>
            <rect
              x={barX}
              y={barY}
              width={STAMINA_BAR_WIDTH}
              height={STAMINA_BAR_HEIGHT}
              rx={1.4}
              className={styles.staminaTrack}
            />
            {staminaWidth > 0 ? (
              <rect
                x={barX}
                y={barY}
                width={staminaWidth}
                height={STAMINA_BAR_HEIGHT}
                rx={1.4}
                className={`${styles.staminaFill} ${stamina.tier === 'low' ? styles.staminaLowPulse : ''}`.trim()}
                fill={stamina.color}
              />
            ) : null}
          </>
        ) : null}
      </motion.g>
    </>
  );
}
