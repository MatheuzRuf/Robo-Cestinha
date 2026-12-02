import type { BallTrajectory, Frame } from '../../../../types/game';
import { computeBallFlightPlan, normalizeShotTarget, shotArcPeakFt } from '../../hooks/ballFlight';
import styles from './CourtStage.module.css';
import { Ball } from './Ball';
import { Court } from './Court';
import { Player, STAMINA_LEGEND_TIERS } from './Player';
import { CourtEffectBanner, CourtEffectsSvg, type FrameEffect } from './CourtEffects';
import { SCALE, gameToSvg, type HoopSide } from '../../../../config/court';
import trajectoryStyles from './Ball.module.css';
import { startTransition, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from '../../../../lib/i18n/i18n';

interface CourtStageProps {
  frame: Frame | null;
  previousFrame?: Frame | null;
  transitionDurationMs: number;
  madeBasketSide?: HoopSide;
  effects?: FrameEffect[];
  onPlayEffects?: (effects: FrameEffect[], delays: { rimImpactDelayMs: number; reboundCatchDelayMs: number }) => void;
}

const STANDARD_BANNER_MIN_MS = 2000;
const HIGH_IMPACT_BANNER_MIN_MS = 2600;
const STANDARD_BANNER_FACTOR = 2.2;
const HIGH_IMPACT_BANNER_FACTOR = 2.8;
const HIGH_IMPACT_KINDS = new Set<FrameEffect['kind']>(['score', 'steal', 'intercept']);

// Lower number = higher banner priority. A missed shot + rebound frame now
// always surfaces the rebound banner instead of being hidden behind "MISSED".
const EFFECT_BANNER_PRIORITY: Record<FrameEffect['kind'], number> = {
  score: 0,
  rebound: 1,
  intercept: 2,
  steal: 3,
  foul: 4,
  miss: 5,
};

export function CourtStage({
  frame,
  previousFrame,
  transitionDurationMs,
  madeBasketSide,
  effects,
  onPlayEffects,
}: CourtStageProps) {
  const { t } = useTranslation();
  const transitionDuration = transitionDurationMs / 1000;
  const [visibleTrajectory, setVisibleTrajectory] = useState<BallTrajectory | null>(null);
  const [visibleBanner, setVisibleBanner] = useState<{ effect: FrameEffect; holdMs: number } | null>(null);
  const trajectoryStartRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const trajectoryTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const bannerTimeoutRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const startBannerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSoundEffectsKeyRef = useRef<string | null>(null);

  const primaryEffect = effects?.length
    ? effects.reduce<FrameEffect | null>((best, effect) => {
        if (!best) return effect;
        return EFFECT_BANNER_PRIORITY[effect.kind] < EFFECT_BANNER_PRIORITY[best.kind] ? effect : best;
      }, null)
    : null;
  const primaryEffectKey = primaryEffect ? `${primaryEffect.kind}-${primaryEffect.sequence}` : null;
  const isHighImpact = primaryEffect ? HIGH_IMPACT_KINDS.has(primaryEffect.kind) : false;
  const bannerHoldMs = isHighImpact
    ? Math.max(HIGH_IMPACT_BANNER_MIN_MS, Math.round(transitionDurationMs * HIGH_IMPACT_BANNER_FACTOR))
    : Math.max(STANDARD_BANNER_MIN_MS, Math.round(transitionDurationMs * STANDARD_BANNER_FACTOR));

  // Full per-leg ball flight plan for this frame, including shot arcs, catch
  // dwell, and rebound timing.
  const flightPlan = useMemo(
    () => (frame ? computeBallFlightPlan(previousFrame, frame) : null),
    [frame, previousFrame],
  );
  const catchInfo = flightPlan?.reboundCatch ?? null;
  const reboundCatchDelayMs = catchInfo ? Math.round(catchInfo.timeFraction * transitionDurationMs * 0.9) : 0;
  const trajectoryDelayMs =
    catchInfo && catchInfo.moveDelayFraction > 0 && catchInfo.moveDelayFraction < 0.99
      ? Math.round(catchInfo.moveDelayFraction * transitionDurationMs)
      : 0;

  useEffect(() => {
    if (trajectoryStartRef.current) {
      clearTimeout(trajectoryStartRef.current);
      trajectoryStartRef.current = undefined;
    }
    if (trajectoryTimeoutRef.current) {
      clearTimeout(trajectoryTimeoutRef.current);
      trajectoryTimeoutRef.current = undefined;
    }

    if (!frame?.trajectory) {
      startTransition(() => setVisibleTrajectory(null));
      return;
    }

    const activeTrajectory = frame.trajectory;
    const clearAfterMs = Math.max(80, transitionDurationMs - trajectoryDelayMs);

    if (trajectoryDelayMs > 0) {
      startTransition(() => setVisibleTrajectory(null));
      trajectoryStartRef.current = setTimeout(() => {
        startTransition(() => setVisibleTrajectory(activeTrajectory));
        trajectoryStartRef.current = undefined;
        trajectoryTimeoutRef.current = setTimeout(() => {
          startTransition(() => setVisibleTrajectory(null));
          trajectoryTimeoutRef.current = undefined;
        }, clearAfterMs);
      }, trajectoryDelayMs);
      return;
    }

    startTransition(() => setVisibleTrajectory(activeTrajectory));
    trajectoryTimeoutRef.current = setTimeout(() => {
      startTransition(() => setVisibleTrajectory(null));
      trajectoryTimeoutRef.current = undefined;
    }, transitionDurationMs);
  }, [frame, trajectoryDelayMs, transitionDurationMs]);

  const hasScoreEffect = effects?.some((effect) => effect.kind === 'score') ?? false;
  // Normal made baskets render on the kickoff frame where the ball is already at
  // the rim at t=0 (delay 0). Only a final-frame overtime game-winner still sits
  // on a shot frame and needs to wait for its flight.
  const rimImpactDelayMs =
    hasScoreEffect && frame?.trajectory?.type === 'shot' ? Math.round(transitionDurationMs * 0.85) : 0;
  const bannerStartDelayMs = primaryEffect
    ? primaryEffect.kind === 'rebound'
      ? reboundCatchDelayMs
      : primaryEffect.kind === 'score'
        ? rimImpactDelayMs
        : 0
    : 0;

  const effectsKey = effects?.length ? effects.map((effect) => `${effect.kind}-${effect.sequence}`).join(',') : null;

  useEffect(() => {
    if (!frame) {
      if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
      if (startBannerRef.current) clearTimeout(startBannerRef.current);
      setVisibleBanner(null);
      return;
    }
    if (!primaryEffect) {
      // Keep the active action card visible until its hold timer completes or a newer event arrives.
      return;
    }
    if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
    if (startBannerRef.current) clearTimeout(startBannerRef.current);

    if (bannerStartDelayMs > 0) {
      startBannerRef.current = setTimeout(
        () => setVisibleBanner({ effect: primaryEffect, holdMs: bannerHoldMs }),
        bannerStartDelayMs,
      );
      bannerTimeoutRef.current = setTimeout(() => {
        setVisibleBanner(null);
        bannerTimeoutRef.current = undefined;
      }, bannerStartDelayMs + bannerHoldMs);
    } else {
      setVisibleBanner({ effect: primaryEffect, holdMs: bannerHoldMs });
      bannerTimeoutRef.current = setTimeout(() => {
        setVisibleBanner(null);
        bannerTimeoutRef.current = undefined;
      }, bannerHoldMs);
    }
    // The banner only depends on which effect became active, not on every re-render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [frame === null, primaryEffectKey, bannerHoldMs, bannerStartDelayMs]);

  useEffect(() => {
    if (!onPlayEffects || !effects?.length || !effectsKey) return;
    if (lastSoundEffectsKeyRef.current === effectsKey) return;
    lastSoundEffectsKeyRef.current = effectsKey;
    onPlayEffects(effects, { rimImpactDelayMs, reboundCatchDelayMs });
  }, [effects, effectsKey, onPlayEffects, reboundCatchDelayMs, rimImpactDelayMs]);

  useEffect(() => {
    return () => {
      if (trajectoryStartRef.current) clearTimeout(trajectoryStartRef.current);
      if (trajectoryTimeoutRef.current) clearTimeout(trajectoryTimeoutRef.current);
      if (bannerTimeoutRef.current) clearTimeout(bannerTimeoutRef.current);
      if (startBannerRef.current) clearTimeout(startBannerRef.current);
    };
  }, []);

  const hasStamina = frame?.players.some((player) => player.stamina !== undefined && player.stamina !== null) ?? false;

  // The rebounder holds position until the ball arrives and is secured before starting the next move.
  const rebounderId = useMemo(() => {
    if (!catchInfo || !previousFrame) return null;
    if (previousFrame.ball.holderId) return previousFrame.ball.holderId;

    let bestId: string | null = null;
    let bestDistance = Number.POSITIVE_INFINITY;
    for (const player of previousFrame.players) {
      const distance = Math.hypot(player.x - catchInfo.point.x, player.y - catchInfo.point.y);
      if (distance < bestDistance) {
        bestDistance = distance;
        bestId = player.id;
      }
    }
    return bestDistance < 3 ? bestId : null;
  }, [catchInfo, previousFrame]);

  const trajectory = visibleTrajectory;
  const flightStartFt = catchInfo ? catchInfo.point : (flightPlan?.points[0] ?? null);
  const flightEndFt = flightPlan?.points.at(-1) ?? null;
  const trajectoryStartFt = trajectory ? (flightStartFt ?? trajectory.from) : null;
  const trajectoryEndFt = trajectory
    ? trajectory.type === 'shot'
      ? normalizeShotTarget(trajectory.to)
      : (flightEndFt ?? trajectory.to)
    : null;
  const start = trajectoryStartFt ? gameToSvg(trajectoryStartFt.x, trajectoryStartFt.y) : null;
  const end = trajectoryEndFt ? gameToSvg(trajectoryEndFt.x, trajectoryEndFt.y) : null;
  const shotPathD = useMemo(() => {
    if (!trajectory || trajectory.type !== 'shot' || !start || !end || !trajectoryStartFt || !trajectoryEndFt)
      return null;
    const peakPx = shotArcPeakFt(trajectoryStartFt, trajectoryEndFt) * SCALE;
    const midX = (start.cx + end.cx) / 2;
    const controlY = (start.cy + end.cy) / 2 - 2 * peakPx;
    return `M ${start.cx} ${start.cy} Q ${midX} ${controlY} ${end.cx} ${end.cy}`;
  }, [trajectory, start, end, trajectoryStartFt, trajectoryEndFt]);

  const trajectoryClass = trajectory
    ? trajectory.fromTeam !== trajectory.toTeam
      ? trajectoryStyles.opponentTrajectory
      : trajectoryStyles.sameTeamTrajectory
    : undefined;

  const isKickoffReset = frame?.phase === 'kickoff';

  return (
    <div className={styles.stage}>
      <div className={styles.stageTopBar}>
        <div className={styles.stageTopLeft}>
          {hasStamina ? (
            <div className={styles.staminaLegend} aria-label={t('match_broadcast.stamina.label')}>
              <span className={styles.staminaLegendTitle}>{t('match_broadcast.stamina.label')}</span>
              {STAMINA_LEGEND_TIERS.map((tier) => (
                <span key={tier.tier} className={styles.staminaLegendItem}>
                  <span className={styles.staminaLegendSwatch} style={{ background: tier.color }} />
                  <span>{t(`match_broadcast.stamina.${tier.tier}`)}</span>
                </span>
              ))}
            </div>
          ) : null}
        </div>
        <div className={styles.stageBannerSlot}>
          {visibleBanner ? <CourtEffectBanner effect={visibleBanner.effect} durationMs={visibleBanner.holdMs} /> : null}
        </div>
        <div className={styles.stageTopRight} aria-hidden="true" />
      </div>
      <div className={styles.svgCanvas}>
        <svg
          viewBox="-32 -22 1004 548"
          preserveAspectRatio="xMidYMid meet"
          role="img"
          aria-label={t('match_broadcast.simulation.court_label')}
        >
          <Court madeBasketSide={madeBasketSide} basketPulseDelayMs={rimImpactDelayMs} />
          {shotPathD ? (
            <path d={shotPathD} className={`${trajectoryStyles.trajectory} ${trajectoryClass ?? ''}`.trim()} />
          ) : start && end ? (
            <line
              x1={start.cx}
              y1={start.cy}
              x2={end.cx}
              y2={end.cy}
              className={`${trajectoryStyles.trajectory} ${trajectoryClass ?? ''}`.trim()}
            />
          ) : null}
          {frame?.players.map((player) => (
            <Player
              key={player.id}
              player={player}
              transitionDuration={transitionDuration}
              motionDelay={
                player.id === rebounderId && catchInfo && catchInfo.moveDelayFraction < 0.99
                  ? catchInfo.moveDelayFraction * transitionDuration
                  : 0
              }
              isKickoffReset={isKickoffReset}
            />
          ))}
          {frame && flightPlan ? (
            <Ball plan={flightPlan} transitionDuration={transitionDuration} isHeld={frame.ball.isHeld ?? false} />
          ) : null}
          {effects && effects.length ? (
            <CourtEffectsSvg
              effects={effects}
              rimImpactDelayMs={rimImpactDelayMs}
              reboundCatchDelayMs={reboundCatchDelayMs}
            />
          ) : null}
        </svg>
      </div>
    </div>
  );
}
