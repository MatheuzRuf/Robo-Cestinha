import type { Frame } from '../../../../types/game';
import { computeBallFlightPlan, normalizeShotTarget, shotArcPeakFt } from '../../hooks/ballFlight';
import styles from './CourtStage.module.css';
import { Ball } from './Ball';
import { Court } from './Court';
import { Player, STAMINA_LEGEND_TIERS, type PlayerMotionKeyframes } from './Player';
import { CourtEffectBanner, CourtEffectsSvg, type FrameEffect, type StealEffect } from './CourtEffects';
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
  onPlayEffects?: (
    effects: FrameEffect[],
    delays: {
      rimImpactDelayMs: number;
      reboundCatchDelayMs: number;
      stealImpactDelayMs: number;
      interceptImpactDelayMs: number;
    },
  ) => void;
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
  const [delayedReadyFrame, setDelayedReadyFrame] = useState<Frame | null>(null);
  const [expiredFrame, setExpiredFrame] = useState<Frame | null>(null);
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
      return;
    }

    const activeFrame = frame;
    const clearAfterMs = Math.max(80, transitionDurationMs - trajectoryDelayMs);

    if (trajectoryDelayMs > 0) {
      trajectoryStartRef.current = setTimeout(() => {
        startTransition(() => setDelayedReadyFrame(activeFrame));
        trajectoryStartRef.current = undefined;
        trajectoryTimeoutRef.current = setTimeout(() => {
          startTransition(() => setExpiredFrame(activeFrame));
          trajectoryTimeoutRef.current = undefined;
        }, clearAfterMs);
      }, trajectoryDelayMs);
      return;
    }

    trajectoryTimeoutRef.current = setTimeout(() => {
      startTransition(() => setExpiredFrame(activeFrame));
      trajectoryTimeoutRef.current = undefined;
    }, transitionDurationMs);
  }, [frame, trajectoryDelayMs, transitionDurationMs]);

  const hasScoreEffect = effects?.some((effect) => effect.kind === 'score') ?? false;
  const stealEffect = effects?.find((effect): effect is StealEffect => effect.kind === 'steal') ?? null;
  const hasInterceptEffect = effects?.some((effect) => effect.kind === 'intercept') ?? false;

  // On-ball steal choreography: defender physically closes in to make body contact with
  // the ball handler, strips the ball at contact, and pulls back with possession.
  const stealChoreography = useMemo(() => {
    if (!stealEffect || !frame || !previousFrame || catchInfo || !flightPlan) return null;
    const defenderPrev = previousFrame.players.find((player) => player.id === stealEffect.defenderId);
    const defenderCurr = frame.players.find((player) => player.id === stealEffect.defenderId);
    const victimId = previousFrame.ball.holderId ?? null;
    const victimPrev = victimId
      ? (previousFrame.players.find((player) => player.id === victimId) ?? null)
      : stealEffect.victimPos;
    if (!defenderPrev || !defenderCurr || !victimPrev) return null;

    const dx = victimPrev.x - defenderPrev.x;
    const dy = victimPrev.y - defenderPrev.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 0.5 || dist > 14) return null;

    const contactGapFt = 2.3;
    const lungeDist = Math.max(0, dist - contactGapFt);
    const contactPt =
      dist > contactGapFt
        ? {
            x: defenderPrev.x + (dx / dist) * lungeDist,
            y: defenderPrev.y + (dy / dist) * lungeDist,
          }
        : { x: victimPrev.x, y: victimPrev.y };

    const startSvg = gameToSvg(defenderPrev.x, defenderPrev.y);
    const contactSvg = gameToSvg(contactPt.x, contactPt.y);
    const endSvg = gameToSvg(defenderCurr.x, defenderCurr.y);

    const defenderKeyframes: PlayerMotionKeyframes = {
      x: [startSvg.cx, contactSvg.cx, contactSvg.cx, endSvg.cx],
      y: [startSvg.cy, contactSvg.cy, contactSvg.cy, endSvg.cy],
      times: [0, 0.36, 0.48, 1],
    };

    const syncedBallPlan = {
      ...flightPlan,
      points: [
        { x: victimPrev.x, y: victimPrev.y, z: 0, held: true },
        { x: victimPrev.x, y: victimPrev.y, z: 0, held: true },
        { x: contactPt.x, y: contactPt.y, z: 0.6, held: true },
        { x: defenderCurr.x, y: defenderCurr.y, z: 0, held: true },
      ],
      times: [0, 0.36, 0.48, 1],
    };

    return {
      defenderId: stealEffect.defenderId,
      victimId,
      contactPt,
      impactFraction: 0.38,
      victimHoldFraction: 0.44,
      defenderKeyframes,
      ballPlan: syncedBallPlan,
    };
  }, [catchInfo, flightPlan, frame, previousFrame, stealEffect]);

  const activeFlightPlan = useMemo(() => {
    if (stealChoreography?.ballPlan) return stealChoreography.ballPlan;
    if (
      hasInterceptEffect &&
      flightPlan &&
      !catchInfo &&
      (frame?.trajectory?.type === 'pass' || frame?.trajectory?.type === 'inbound') &&
      flightPlan.points.length === 2
    ) {
      const [origin, interceptPoint] = flightPlan.points;
      // Ball travels from passer to interceptor and stops early in the interceptor's hands.
      return {
        ...flightPlan,
        points: [origin, { ...interceptPoint, held: true }, { ...interceptPoint, held: true }],
        times: [0, 0.65, 1],
      };
    }
    return flightPlan;
  }, [catchInfo, flightPlan, frame?.trajectory?.type, hasInterceptEffect, stealChoreography]);

  // Normal made baskets render on the kickoff frame where the ball is already at
  // the rim at t=0 (delay 0). Only a final-frame overtime game-winner still sits
  // on a shot frame and needs to wait for its flight.
  const rimImpactDelayMs =
    hasScoreEffect && frame?.trajectory?.type === 'shot' ? Math.round(transitionDurationMs * 0.85) : 0;
  const stealImpactDelayMs = stealEffect
    ? Math.round(transitionDurationMs * (stealChoreography?.impactFraction ?? 0.45))
    : 0;
  const interceptImpactDelayMs =
    hasInterceptEffect && (frame?.trajectory?.type === 'pass' || frame?.trajectory?.type === 'inbound')
      ? Math.round(trajectoryDelayMs + (transitionDurationMs - trajectoryDelayMs) * 0.65)
      : 0;
  const bannerStartDelayMs = primaryEffect
    ? primaryEffect.kind === 'rebound'
      ? reboundCatchDelayMs
      : primaryEffect.kind === 'score'
        ? rimImpactDelayMs
        : primaryEffect.kind === 'steal'
          ? stealImpactDelayMs
          : primaryEffect.kind === 'intercept'
            ? interceptImpactDelayMs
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
    onPlayEffects(effects, { rimImpactDelayMs, reboundCatchDelayMs, stealImpactDelayMs, interceptImpactDelayMs });
  }, [
    effects,
    effectsKey,
    interceptImpactDelayMs,
    onPlayEffects,
    reboundCatchDelayMs,
    rimImpactDelayMs,
    stealImpactDelayMs,
  ]);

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

  const trajectory =
    frame?.trajectory && expiredFrame !== frame && (trajectoryDelayMs === 0 || delayedReadyFrame === frame)
      ? frame.trajectory
      : null;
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
  // On intercepted passes, draw the complete pass line all the way to the intended
  // teammate while the ball animation stops early at the interceptor (`end`).
  // Falls back to ray-aligned teammate inference for older stored replays lacking `intendedTo`.
  const intendedTargetFt = useMemo(() => {
    if (!trajectory || trajectory.type === 'shot') return null;
    if (trajectory.intendedTo) return trajectory.intendedTo;
    if (trajectory.fromTeam === trajectory.toTeam || !trajectoryStartFt || !trajectoryEndFt || !previousFrame) {
      return null;
    }
    const vx = trajectoryEndFt.x - trajectoryStartFt.x;
    const vy = trajectoryEndFt.y - trajectoryStartFt.y;
    const segLen = Math.hypot(vx, vy);
    if (segLen < 1) return null;
    const ux = vx / segLen;
    const uy = vy / segLen;
    const passerId = previousFrame.ball.holderId;

    let best: { x: number; y: number } | null = null;
    let bestScore = Number.POSITIVE_INFINITY;
    for (const candidate of previousFrame.players) {
      if (candidate.team !== trajectory.fromTeam || candidate.id === passerId) continue;
      const rx = candidate.x - trajectoryStartFt.x;
      const ry = candidate.y - trajectoryStartFt.y;
      const along = rx * ux + ry * uy;
      if (along <= segLen + 2) continue;
      const perp = Math.abs(rx * uy - ry * ux);
      if (perp > 9) continue;
      const score = perp * 2 + (along - segLen) * 0.25;
      if (score < bestScore) {
        bestScore = score;
        best = { x: candidate.x, y: candidate.y };
      }
    }
    return best;
  }, [previousFrame, trajectory, trajectoryEndFt, trajectoryStartFt]);

  const intendedEnd = intendedTargetFt ? gameToSvg(intendedTargetFt.x, intendedTargetFt.y) : null;
  const passLineEnd =
    intendedEnd && end && Math.hypot(intendedEnd.cx - end.cx, intendedEnd.cy - end.cy) > 12 ? intendedEnd : end;
  const isCompleteInterceptedPass = Boolean(intendedEnd && passLineEnd === intendedEnd);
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
          ) : start && passLineEnd ? (
            <line
              x1={start.cx}
              y1={start.cy}
              x2={passLineEnd.cx}
              y2={passLineEnd.cy}
              className={`${trajectoryStyles.trajectory} ${
                isCompleteInterceptedPass ? trajectoryStyles.sameTeamTrajectory : (trajectoryClass ?? '')
              }`.trim()}
            />
          ) : null}
          {frame?.players.map((player) => {
            const isStealDefender = stealChoreography?.defenderId === player.id;
            const isStealVictim = stealChoreography?.victimId === player.id;
            const motionDelay =
              player.id === rebounderId && catchInfo && catchInfo.moveDelayFraction < 0.99
                ? catchInfo.moveDelayFraction * transitionDuration
                : isStealVictim && stealChoreography
                  ? stealChoreography.victimHoldFraction * transitionDuration
                  : 0;
            return (
              <Player
                key={player.id}
                player={player}
                transitionDuration={transitionDuration}
                motionDelay={motionDelay}
                motionKeyframes={isStealDefender ? stealChoreography.defenderKeyframes : null}
                isKickoffReset={isKickoffReset}
              />
            );
          })}
          {frame && activeFlightPlan ? (
            <Ball plan={activeFlightPlan} transitionDuration={transitionDuration} isHeld={frame.ball.isHeld ?? false} />
          ) : null}
          {effects && effects.length ? (
            <CourtEffectsSvg
              effects={effects}
              rimImpactDelayMs={rimImpactDelayMs}
              reboundCatchDelayMs={reboundCatchDelayMs}
              stealImpactDelayMs={stealImpactDelayMs}
              stealContactPos={stealChoreography?.contactPt ?? null}
              interceptImpactDelayMs={interceptImpactDelayMs}
            />
          ) : null}
        </svg>
      </div>
    </div>
  );
}
