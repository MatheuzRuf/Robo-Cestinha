import { useId, useMemo, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowUp, Play } from 'lucide-react';
import { useNavigate, useParams } from 'react-router-dom';
import { Button } from '../../components/Button';
import { Card } from '../../components/Card';
import { NbaImage } from '../../components/NbaImage';
import { TrophyShowcase } from '../../components/TrophyShowcase';
import { useTranslation } from '../../lib/i18n/i18n';
import { getNbaPlayerHeadshotUrl } from '../../lib/nbaImages';
import { simulationService } from '../../services/simulationService';
import { useSessionStore } from '../../stores/sessionStore';
import type { SimulationPlayer, SimulationResponse, SimulationTeam } from '../../types/matchBroadcast';
import {
  buildLeadMarginSummary,
  buildPassingNetwork,
  buildPlayerHeatmap,
  buildPlayerShots,
  buildScorePath,
  deriveMatchStats,
  deriveMatchTrophies,
  type PassingLink,
  type PlayerMatchStats,
} from './stats';
import styles from './MatchStats.module.css';

type HeatmapLayerMode = 'both' | 'heat' | 'shots';
type BoxScoreSortKey =
  'points' | 'fgPct' | 'threePct' | 'rebounds' | 'assists' | 'steals' | 'passesCompleted' | 'turnovers' | 'fouls';

type Translate = (key: string, values?: Record<string, string | number>) => string;
type TooltipAnchor = 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';

function tooltipAnchorFromPointer(clientX: number, clientY: number, rect: DOMRect): TooltipAnchor {
  const isPointerOnLeft = clientX < rect.left + rect.width / 2;
  const isPointerOnTop = clientY < rect.top + rect.height / 2;
  return `${isPointerOnTop ? 'bottom' : 'top'}-${isPointerOnLeft ? 'right' : 'left'}`;
}

function frameIndexFromClientX(clientX: number, left: number, width: number, frameCount: number) {
  if (frameCount <= 1 || width <= 0) return 0;
  const progress = Math.max(0, Math.min(1, (clientX - left) / width));
  return Math.round(progress * (frameCount - 1));
}

function formatScoreChange(value: number) {
  return value > 0 ? `+${value}` : String(value);
}

function FrameHoverCard({
  simulation,
  frameIndex,
  anchor,
  t,
}: {
  simulation: SimulationResponse;
  frameIndex: number;
  anchor: TooltipAnchor;
  t: Translate;
}) {
  const frame = simulation.frames[frameIndex];
  if (!frame) return null;

  const previousFrame = simulation.frames[frameIndex - 1];
  const homeChange = frame.score.home - (previousFrame?.score.home ?? frame.score.home);
  const awayChange = frame.score.away - (previousFrame?.score.away ?? frame.score.away);
  const margin = frame.score.home - frame.score.away;
  const leaderText =
    margin === 0
      ? t('match_stats.hover_tied')
      : t('match_stats.hover_leader', {
          team: margin > 0 ? simulation.teams.home.abbreviation : simulation.teams.away.abbreviation,
          points: Math.abs(margin),
        });
  const possessionTeam = [simulation.teams.home, simulation.teams.away].find(
    (team) => team.teamId === frame.possessionTeamId,
  );
  const possessionPlayer = simulation.players.find((player) => player.playerId === frame.playerWithBallId);
  const possessionText = possessionTeam
    ? [possessionTeam.abbreviation, possessionPlayer?.name].filter(Boolean).join(' · ')
    : t('match_stats.hover_no_possession');

  return (
    <div className={styles.frameHoverCard} data-anchor={anchor} role="status" aria-live="polite" aria-atomic="true">
      <p className={styles.frameHoverStep}>{t('match_stats.hover_step', { step: frame.iteration })}</p>
      <div className={styles.frameHoverScores}>
        {[
          { team: simulation.teams.home, score: frame.score.home, change: homeChange, side: 'home' as const },
          { team: simulation.teams.away, score: frame.score.away, change: awayChange, side: 'away' as const },
        ].map(({ team, score, change, side }) => (
          <div className={styles.frameHoverTeam} key={team.teamId}>
            <span className={side === 'home' ? styles.homeLegend : styles.awayLegend}>{team.abbreviation}</span>
            <strong>{score}</strong>
            <small>
              {t('match_stats.hover_points_this_step')}: {formatScoreChange(change)}
            </small>
          </div>
        ))}
      </div>
      <div className={styles.frameHoverMeta}>
        <span>{t('match_stats.hover_lead_label')}</span>
        <strong>{leaderText}</strong>
      </div>
      <div className={styles.frameHoverMeta}>
        <span>{t('match_stats.hover_possession')}</span>
        <strong>{possessionText}</strong>
      </div>
    </div>
  );
}

function percentage(made: number, attempted: number, locale: string) {
  if (!attempted) return '—';
  return `${((made / attempted) * 100).toLocaleString(locale, { maximumFractionDigits: 1, minimumFractionDigits: 1 })}%`;
}

function fieldGoalLine(made: number, attempted: number, locale: string) {
  return `${made}/${attempted} · ${percentage(made, attempted, locale)}`;
}

function PlayerRoster({
  players,
  homeTeam,
  awayTeam,
  selectedPlayerId,
  onSelect,
  t,
}: {
  players: PlayerMatchStats[];
  homeTeam: SimulationTeam;
  awayTeam: SimulationTeam;
  selectedPlayerId: string | null;
  onSelect: (playerId: string) => void;
  t: Translate;
}) {
  const rosterPlayers = [...players].sort(
    (left, right) =>
      Number(left.player.side !== 'home') - Number(right.player.side !== 'home') ||
      left.player.name.localeCompare(right.player.name),
  );
  const rosterGroups = [
    { side: 'home' as const, team: homeTeam, players: rosterPlayers.filter((row) => row.player.side === 'home') },
    { side: 'away' as const, team: awayTeam, players: rosterPlayers.filter((row) => row.player.side === 'away') },
  ];

  return (
    <Card className={styles.playersPanel}>
      <div className={styles.playersHeading}>
        <div>
          <h2>{t('match_stats.lineups')}</h2>
          <p>{t('match_stats.lineups_note')}</p>
        </div>
      </div>
      <div className={styles.teamRosterGrid}>
        {rosterGroups.map(({ side, team, players: teamPlayers }) => (
          <section
            key={team.teamId}
            className={`${styles.teamRoster} ${side === 'home' ? styles.homeRoster : styles.awayRoster}`}
          >
            <header className={styles.teamRosterHeading}>
              <NbaImage
                kind="team"
                nbaId={team.nbaTeamId}
                alt={`${team.name} logo`}
                fallback={team.abbreviation}
                className={styles.rosterTeamLogo}
              />
              <div>
                <h3>{team.name}</h3>
                <span>{t('match_stats.roster_count', { count: teamPlayers.length })}</span>
              </div>
            </header>
            <div className={styles.playerGrid}>
              {teamPlayers.map((row) => (
                <button
                  key={row.player.playerId}
                  className={`${styles.playerCard} ${
                    selectedPlayerId === row.player.playerId ? styles.selectedPlayer : ''
                  }`}
                  type="button"
                  title={row.player.name}
                  aria-pressed={selectedPlayerId === row.player.playerId}
                  onClick={() => onSelect(row.player.playerId)}
                >
                  <NbaImage
                    kind="player"
                    nbaId={row.player.nbaPlayerId}
                    alt=""
                    fallback={row.player.name}
                    size="profile"
                    className={styles.rosterPlayerImage}
                  />
                  <span className={styles.playerCardShade} />
                  <span className={styles.playerCardCopy}>
                    <strong>{row.player.name}</strong>
                    <span>{row.player.position}</span>
                  </span>
                </button>
              ))}
            </div>
          </section>
        ))}
      </div>
    </Card>
  );
}

function CourtHeatmap({
  simulation,
  player,
  description,
  mode,
  t,
  large = false,
}: {
  simulation: SimulationResponse;
  player: SimulationPlayer;
  description: string;
  mode: HeatmapLayerMode;
  t: Translate;
  large?: boolean;
}) {
  const uid = useId().replace(/:/g, '');
  const clipId = `heatmap-court-clip-${uid}`;
  const blurId = `heatmap-blur-${uid}`;
  const coolGradId = `heat-cool-${uid}`;
  const warmGradId = `heat-warm-${uid}`;
  const hotGradId = `heat-hot-${uid}`;

  const cells = useMemo(
    () => buildPlayerHeatmap(simulation.frames, player.playerId),
    [simulation.frames, player.playerId],
  );
  const shots = useMemo(() => buildPlayerShots(simulation, player.playerId), [simulation, player.playerId]);
  const showHeat = mode === 'both' || mode === 'heat';
  const showShots = mode === 'both' || mode === 'shots';

  return (
    <div className={styles.courtHeatmapWrap}>
      <svg
        className={`${styles.court} ${large ? styles.largeCourt : ''}`}
        viewBox="0 0 940 500"
        role="img"
        aria-labelledby="court-title court-description"
      >
        <title id="court-title">{player.name}</title>
        <desc id="court-description">{description}</desc>
        <defs>
          <clipPath id={clipId}>
            <rect x="14" y="14" width="912" height="472" rx="10" />
          </clipPath>
          <filter id={blurId} x="-20%" y="-20%" width="140%" height="140%">
            <feGaussianBlur stdDeviation="20" />
          </filter>
          <radialGradient id={coolGradId}>
            <stop offset="0%" stopColor="#f59e0b" stopOpacity="0.42" />
            <stop offset="65%" stopColor="#fbbf24" stopOpacity="0.16" />
            <stop offset="100%" stopColor="#fbbf24" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={warmGradId}>
            <stop offset="0%" stopColor="#f97316" stopOpacity="0.65" />
            <stop offset="55%" stopColor="#fb923c" stopOpacity="0.3" />
            <stop offset="100%" stopColor="#fbbf24" stopOpacity="0" />
          </radialGradient>
          <radialGradient id={hotGradId}>
            <stop offset="0%" stopColor="#dc2626" stopOpacity="0.88" />
            <stop offset="45%" stopColor="#ea580c" stopOpacity="0.58" />
            <stop offset="80%" stopColor="#f59e0b" stopOpacity="0.22" />
            <stop offset="100%" stopColor="#fbbf24" stopOpacity="0" />
          </radialGradient>
        </defs>

        <rect className={styles.courtSurface} x="14" y="14" width="912" height="472" rx="10" />

        {showHeat ? (
          <g clipPath={`url(#${clipId})`} filter={`url(#${blurId})`}>
            {cells.map((cell) => {
              const gradId = cell.intensity >= 0.65 ? hotGradId : cell.intensity >= 0.3 ? warmGradId : coolGradId;
              const radius = 44 + cell.intensity * 30;
              return (
                <circle
                  key={`${cell.x}-${cell.y}`}
                  cx={cell.x}
                  cy={cell.y}
                  r={radius}
                  fill={`url(#${gradId})`}
                  opacity={0.35 + cell.intensity * 0.65}
                />
              );
            })}
          </g>
        ) : null}

        <g className={styles.courtLinesGroup} pointerEvents="none">
          <rect className={styles.courtBoundary} x="14" y="14" width="912" height="472" rx="10" />
          <line className={styles.courtLine} x1="470" y1="14" x2="470" y2="486" />
          <circle className={styles.courtLine} cx="470" cy="250" r="62" />
          <circle className={styles.courtLine} cx="470" cy="250" r="20" />
          <rect className={styles.courtPaint} x="14" y="170" width="186" height="160" />
          <rect className={styles.courtPaint} x="740" y="170" width="186" height="160" />
          <circle className={styles.courtLine} cx="200" cy="250" r="58" />
          <circle className={styles.courtLine} cx="740" cy="250" r="58" />
          <path className={styles.courtLine} d="M 14 42 H 138 A 232 232 0 0 1 138 458 H 14" />
          <path className={styles.courtLine} d="M 926 42 H 802 A 232 232 0 0 0 802 458 H 926" />
          <line className={styles.courtBackboard} x1="44" y1="222" x2="44" y2="278" />
          <line className={styles.courtBackboard} x1="896" y1="222" x2="896" y2="278" />
          <circle className={styles.courtRim} cx="56" cy="250" r="9" />
          <circle className={styles.courtRim} cx="884" cy="250" r="9" />
        </g>

        {showShots ? (
          <g>
            {shots.map((shot) =>
              shot.made ? (
                <g key={`shot-${shot.sequence}`} className={styles.shotMadeMarker}>
                  <title>{t('match_stats.heatmap_shot_made_title', { value: shot.shotValue })}</title>
                  <circle cx={shot.x} cy={shot.y} r={shot.shotValue === 3 ? 9 : 7.5} />
                </g>
              ) : (
                <g key={`shot-${shot.sequence}`} className={styles.shotMissedMarker}>
                  <title>{t('match_stats.heatmap_shot_missed_title', { value: shot.shotValue })}</title>
                  <circle cx={shot.x} cy={shot.y} r={8.5} className={styles.shotMissedBg} />
                  <line x1={shot.x - 4.5} y1={shot.y - 4.5} x2={shot.x + 4.5} y2={shot.y + 4.5} />
                  <line x1={shot.x + 4.5} y1={shot.y - 4.5} x2={shot.x - 4.5} y2={shot.y + 4.5} />
                </g>
              ),
            )}
          </g>
        ) : null}
      </svg>

      <div className={styles.heatmapLegendBar}>
        {showHeat ? (
          <div className={styles.thermalLegend}>
            <span>{t('match_stats.heatmap_low')}</span>
            <span className={styles.thermalGradient} aria-hidden="true" />
            <span>{t('match_stats.heatmap_high')}</span>
          </div>
        ) : null}
        {showShots ? (
          <div className={styles.shotLegend}>
            <span className={styles.shotLegendItem}>
              <span className={styles.shotLegendMadeDot} aria-hidden="true" />
              {t('match_stats.heatmap_made')} ({shots.filter((shot) => shot.made).length})
            </span>
            <span className={styles.shotLegendItem}>
              <span className={styles.shotLegendMissedMark} aria-hidden="true">
                ×
              </span>
              {t('match_stats.heatmap_missed')} ({shots.filter((shot) => !shot.made).length})
            </span>
          </div>
        ) : null}
        <span className={styles.attackDirectionBadge}>
          {t(player.side === 'home' ? 'match_stats.heatmap_attacks_right' : 'match_stats.heatmap_attacks_left')}
        </span>
      </div>
    </div>
  );
}

function ScoreProgression({ simulation, t }: { simulation: SimulationResponse; t: Translate }) {
  const homePath = useMemo(() => buildScorePath(simulation.frames, 'home'), [simulation.frames]);
  const awayPath = useMemo(() => buildScorePath(simulation.frames, 'away'), [simulation.frames]);
  const [hoveredFrameIndex, setHoveredFrameIndex] = useState<number | null>(null);
  const [tooltipAnchor, setTooltipAnchor] = useState<TooltipAnchor>('top-right');
  const maxScore = Math.max(1, ...simulation.frames.map((frame) => Math.max(frame.score.home, frame.score.away)));
  const hoveredFrame = hoveredFrameIndex === null ? null : simulation.frames[hoveredFrameIndex];
  const markerX =
    hoveredFrameIndex === null ? 0 : (hoveredFrameIndex / Math.max(1, simulation.frames.length - 1)) * 760;
  const homeMarkerY = hoveredFrame ? 174 - (hoveredFrame.score.home / maxScore) * 168 : 0;
  const awayMarkerY = hoveredFrame ? 174 - (hoveredFrame.score.away / maxScore) * 168 : 0;

  return (
    <Card className={styles.section}>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{t('match_stats.score_progression')}</h2>
          <p>{t('match_stats.score_progression_note')}</p>
        </div>
        <div className={styles.chartLegend}>
          <span className={styles.homeLegend}>{simulation.teams.home.abbreviation}</span>
          <span className={styles.awayLegend}>{simulation.teams.away.abbreviation}</span>
        </div>
      </div>
      <div className={`${styles.chartPlot} ${styles.scoreChartPlot}`}>
        <span className={styles.chartYLabel}>{t('match_stats.score_axis')}</span>
        <svg
          className={styles.scoreChart}
          viewBox="0 0 760 180"
          preserveAspectRatio="none"
          role="img"
          aria-label={t('match_stats.score_progression')}
          aria-description={t('match_stats.chart_keyboard_hint')}
          tabIndex={0}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setHoveredFrameIndex(frameIndexFromClientX(event.clientX, rect.left, rect.width, simulation.frames.length));
            setTooltipAnchor(tooltipAnchorFromPointer(event.clientX, event.clientY, rect));
          }}
          onPointerLeave={() => setHoveredFrameIndex(null)}
          onFocus={() => {
            setTooltipAnchor('top-right');
            setHoveredFrameIndex((current) => current ?? 0);
          }}
          onBlur={() => setHoveredFrameIndex(null)}
          onKeyDown={(event) => {
            if (
              event.key === 'ArrowLeft' ||
              event.key === 'ArrowRight' ||
              event.key === 'Home' ||
              event.key === 'End'
            ) {
              event.preventDefault();
              setHoveredFrameIndex((current) => {
                const currentIndex = current ?? 0;
                if (event.key === 'Home') return 0;
                if (event.key === 'End') return Math.max(0, simulation.frames.length - 1);
                const direction = event.key === 'ArrowRight' ? 1 : -1;
                return Math.min(Math.max(currentIndex + direction, 0), Math.max(0, simulation.frames.length - 1));
              });
            }
          }}
        >
          <line className={styles.chartGridline} x1="0" y1="45" x2="760" y2="45" />
          <line className={styles.chartGridline} x1="0" y1="90" x2="760" y2="90" />
          <line className={styles.chartGridline} x1="0" y1="135" x2="760" y2="135" />
          {homePath ? <polyline className={styles.homeScoreLine} points={homePath} /> : null}
          {awayPath ? <polyline className={styles.awayScoreLine} points={awayPath} /> : null}
          {hoveredFrame ? (
            <g className={styles.chartHoverMarker} aria-hidden="true">
              <line className={styles.chartHoverLine} x1={markerX} y1="0" x2={markerX} y2="180" />
              <circle className={styles.homeScoreMarker} cx={markerX} cy={homeMarkerY} r="7" />
              <circle className={styles.awayScoreMarker} cx={markerX} cy={awayMarkerY} r="7" />
            </g>
          ) : null}
        </svg>
        {hoveredFrameIndex !== null ? (
          <FrameHoverCard simulation={simulation} frameIndex={hoveredFrameIndex} anchor={tooltipAnchor} t={t} />
        ) : null}
      </div>
      <div className={styles.chartAxis}>
        <span>{t('match_stats.first_step')}</span>
        <span className={styles.chartXAxisTitle}>{t('match_stats.simulation_step_axis')}</span>
        <span>{t('match_stats.last_step')}</span>
      </div>
    </Card>
  );
}

function LeadMarginChart({ simulation, t }: { simulation: SimulationResponse; t: Translate }) {
  const summary = useMemo(() => buildLeadMarginSummary(simulation.frames), [simulation.frames]);
  const frameCount = Math.max(1, simulation.frames.length - 1);
  const [hoveredFrameIndex, setHoveredFrameIndex] = useState<number | null>(null);
  const [tooltipAnchor, setTooltipAnchor] = useState<TooltipAnchor>('top-right');
  const hoveredFrame = hoveredFrameIndex === null ? null : simulation.frames[hoveredFrameIndex];
  const maxMargin = Math.max(1, ...simulation.frames.map((frame) => Math.abs(frame.score.home - frame.score.away)));
  const markerX = hoveredFrameIndex === null ? 0 : (hoveredFrameIndex / frameCount) * 760;
  const margin = hoveredFrame ? hoveredFrame.score.home - hoveredFrame.score.away : 0;
  const markerY = 76 - (margin / maxMargin) * 58;

  return (
    <Card className={styles.section}>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{t('match_stats.lead_margin')}</h2>
          <p>{t('match_stats.lead_margin_note')}</p>
        </div>
        <div className={styles.chartLegend}>
          <span className={styles.homeLegend}>{simulation.teams.home.abbreviation}</span>
          <span className={styles.awayLegend}>{simulation.teams.away.abbreviation}</span>
        </div>
      </div>
      <div className={`${styles.chartPlot} ${styles.marginChartPlot}`}>
        <span className={styles.chartYLabel}>{t('match_stats.lead_margin_axis')}</span>
        <svg
          className={styles.marginChart}
          viewBox="0 0 760 205"
          role="img"
          aria-label={t('match_stats.lead_margin')}
          aria-description={t('match_stats.chart_keyboard_hint')}
          tabIndex={0}
          onPointerMove={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setHoveredFrameIndex(frameIndexFromClientX(event.clientX, rect.left, rect.width, simulation.frames.length));
            setTooltipAnchor(tooltipAnchorFromPointer(event.clientX, event.clientY, rect));
          }}
          onPointerLeave={() => setHoveredFrameIndex(null)}
          onFocus={() => {
            setTooltipAnchor('top-right');
            setHoveredFrameIndex((current) => current ?? 0);
          }}
          onBlur={() => setHoveredFrameIndex(null)}
          onKeyDown={(event) => {
            if (
              event.key === 'ArrowLeft' ||
              event.key === 'ArrowRight' ||
              event.key === 'Home' ||
              event.key === 'End'
            ) {
              event.preventDefault();
              setHoveredFrameIndex((current) => {
                const currentIndex = current ?? 0;
                if (event.key === 'Home') return 0;
                if (event.key === 'End') return Math.max(0, simulation.frames.length - 1);
                const direction = event.key === 'ArrowRight' ? 1 : -1;
                return Math.min(Math.max(currentIndex + direction, 0), Math.max(0, simulation.frames.length - 1));
              });
            }
          }}
        >
          <line className={styles.marginBaseline} x1="0" y1="76" x2="760" y2="76" />
          {summary.segments.map((segment, index) => (
            <polyline
              key={`${segment.side}-${index}`}
              className={
                segment.side === 'home'
                  ? styles.homeMarginLine
                  : segment.side === 'away'
                    ? styles.awayMarginLine
                    : styles.tiedMarginLine
              }
              points={segment.points}
            />
          ))}
          {summary.scoringRuns.map((run, index) => {
            const start = 64 + (run.startFrame / frameCount) * 680;
            const end = 64 + (run.endFrame / frameCount) * 680;
            const team = run.side === 'home' ? simulation.teams.home : simulation.teams.away;
            return (
              <rect
                key={`${run.side}-${run.startFrame}-${index}`}
                className={run.side === 'home' ? styles.homeRunBar : styles.awayRunBar}
                x={start}
                y={run.side === 'home' ? 155 : 178}
                width={Math.max(4, end - start)}
                height="9"
                rx="4"
              >
                <title>{t('match_stats.scoring_run_title', { team: team.abbreviation, points: run.points })}</title>
              </rect>
            );
          })}
          {hoveredFrame ? (
            <g className={styles.chartHoverMarker} aria-hidden="true">
              <line className={styles.chartHoverLine} x1={markerX} y1="12" x2={markerX} y2="140" />
              <circle className={styles.marginHoverMarker} cx={markerX} cy={markerY} r="7" />
            </g>
          ) : null}
        </svg>
        {hoveredFrameIndex !== null ? (
          <FrameHoverCard simulation={simulation} frameIndex={hoveredFrameIndex} anchor={tooltipAnchor} t={t} />
        ) : null}
      </div>
      <div className={styles.chartAxis}>
        <span>{t('match_stats.first_step')}</span>
        <span className={styles.chartXAxisTitle}>{t('match_stats.simulation_step_axis')}</span>
        <span>{t('match_stats.last_step')}</span>
      </div>
      <div className={styles.marginHighlights}>
        <div>
          <strong>{summary.leadChanges}</strong>
          <span>{t('match_stats.lead_changes')}</span>
        </div>
        <div>
          <strong>{summary.largestHomeLead}</strong>
          <span>{t('match_stats.largest_lead', { team: simulation.teams.home.abbreviation })}</span>
        </div>
        <div>
          <strong>{summary.largestAwayLead}</strong>
          <span>{t('match_stats.largest_lead', { team: simulation.teams.away.abbreviation })}</span>
        </div>
        <div>
          <strong>{summary.scoringRuns.length}</strong>
          <span>{t('match_stats.scoring_runs')}</span>
        </div>
      </div>
    </Card>
  );
}

function PassingNetworkChart({
  simulation,
  players,
  t,
}: {
  simulation: SimulationResponse;
  players: SimulationPlayer[];
  t: Translate;
}) {
  type HoveredNetworkItem = { kind: 'player'; playerId: string } | { kind: 'link'; link: PassingLink };
  const network = useMemo(() => buildPassingNetwork(simulation, players), [players, simulation]);
  const [hoveredItem, setHoveredItem] = useState<HoveredNetworkItem | null>(null);
  const [tooltipAnchor, setTooltipAnchor] = useState<TooltipAnchor>('top-right');
  const passTotals = useMemo(() => {
    const totals = new Map(players.map((player) => [player.playerId, { sent: 0, received: 0 }]));
    for (const event of simulation.events) {
      if (event.type !== 'pass_completed' || !event.playerId || !event.targetPlayerId) continue;
      const passer = players.find((player) => player.playerId === event.playerId);
      const receiver = players.find((player) => player.playerId === event.targetPlayerId);
      if (!passer || !receiver || passer.teamId !== receiver.teamId) continue;
      totals.get(passer.playerId)!.sent += 1;
      totals.get(receiver.playerId)!.received += 1;
    }
    return totals;
  }, [players, simulation.events]);
  const positions = useMemo(() => {
    const result = new Map<string, { x: number; y: number }>();
    for (const side of ['home', 'away'] as const) {
      const teamPlayers = network.players
        .filter((player) => player.side === side)
        .sort((left, right) => left.name.localeCompare(right.name));
      const centerX = side === 'home' ? 245 : 755;
      teamPlayers.forEach((player, index) => {
        const angle = -Math.PI / 2 + (index / Math.max(1, teamPlayers.length)) * Math.PI * 2;
        result.set(player.playerId, {
          x: centerX + Math.cos(angle) * 132,
          y: 210 + Math.sin(angle) * 122,
        });
      });
    }
    return result;
  }, [network.players]);
  const maxPassCount = Math.max(1, ...network.links.map((link) => link.count));
  const hoveredPlayer =
    hoveredItem?.kind === 'player' ? network.players.find((player) => player.playerId === hoveredItem.playerId) : null;
  const hoveredLink = hoveredItem?.kind === 'link' ? hoveredItem.link : null;
  const hoveredPasser = hoveredLink
    ? network.players.find((player) => player.playerId === hoveredLink.fromPlayerId)
    : null;
  const hoveredReceiver = hoveredLink
    ? network.players.find((player) => player.playerId === hoveredLink.toPlayerId)
    : null;
  const hoveredLinkTeam = hoveredLink
    ? hoveredLink.teamId === simulation.teams.home.teamId
      ? simulation.teams.home
      : simulation.teams.away
    : null;

  return (
    <Card className={styles.section}>
      <div className={styles.sectionHeading}>
        <div>
          <h2>{t('match_stats.passing_network')}</h2>
          <p>{t('match_stats.passing_network_note')}</p>
        </div>
        <div className={styles.chartLegend}>
          <span className={styles.homeLegend}>{simulation.teams.home.abbreviation}</span>
          <span className={styles.awayLegend}>{simulation.teams.away.abbreviation}</span>
        </div>
      </div>
      {network.links.length ? (
        <div className={styles.networkChart}>
          <svg
            className={styles.passingNetwork}
            viewBox="0 0 1000 420"
            role="img"
            aria-label={t('match_stats.passing_network')}
            onPointerMove={(event) => {
              const rect = event.currentTarget.getBoundingClientRect();
              setTooltipAnchor(tooltipAnchorFromPointer(event.clientX, event.clientY, rect));
            }}
          >
            <defs>
              {network.players.map((player, index) => {
                const position = positions.get(player.playerId);
                return position ? (
                  <clipPath key={player.playerId} id={`passing-portrait-${index}`} clipPathUnits="userSpaceOnUse">
                    <circle cx={position.x} cy={position.y} r="19" />
                  </clipPath>
                ) : null;
              })}
            </defs>
            <line className={styles.networkDivider} x1="500" y1="25" x2="500" y2="395" />
            {network.links.map((link) => {
              const from = positions.get(link.fromPlayerId);
              const to = positions.get(link.toPlayerId);
              if (!from || !to) return null;
              const strength = link.count / maxPassCount;
              const className =
                strength >= 0.7 ? styles.strongPassLink : strength >= 0.4 ? styles.mediumPassLink : styles.passLink;
              const isHoveredLink =
                hoveredItem?.kind === 'link' &&
                hoveredItem.link.fromPlayerId === link.fromPlayerId &&
                hoveredItem.link.toPlayerId === link.toPlayerId;
              const middleX = (from.x + to.x) / 2;
              const middleY = (from.y + to.y) / 2 - (from.y < to.y ? 20 : -20);
              const passer = network.players.find((player) => player.playerId === link.fromPlayerId);
              const receiver = network.players.find((player) => player.playerId === link.toPlayerId);
              return (
                <g
                  key={`${link.fromPlayerId}-${link.toPlayerId}`}
                  className={isHoveredLink ? styles.activeNetworkLink : ''}
                  onPointerEnter={() => setHoveredItem({ kind: 'link', link })}
                  onPointerLeave={() => setHoveredItem(null)}
                >
                  <path
                    className={`${className} ${link.teamId === simulation.teams.home.teamId ? styles.homePassLink : styles.awayPassLink}`}
                    d={`M ${from.x} ${from.y} Q ${middleX} ${middleY} ${to.x} ${to.y}`}
                  />
                  <path
                    className={styles.passLinkHitArea}
                    d={`M ${from.x} ${from.y} Q ${middleX} ${middleY} ${to.x} ${to.y}`}
                    tabIndex={0}
                    role="img"
                    aria-label={t('match_stats.pass_connection_title', {
                      passer: passer?.name ?? '',
                      receiver: receiver?.name ?? '',
                      count: link.count,
                    })}
                    onFocus={() => {
                      setTooltipAnchor('top-right');
                      setHoveredItem({ kind: 'link', link });
                    }}
                    onBlur={() => setHoveredItem(null)}
                  />
                </g>
              );
            })}
            {network.players.map((player, index) => {
              const position = positions.get(player.playerId);
              if (!position) return null;
              const headshotUrl = getNbaPlayerHeadshotUrl(player.nbaPlayerId);
              const team =
                player.teamId === simulation.teams.home.teamId ? simulation.teams.home : simulation.teams.away;
              return (
                <g
                  key={player.playerId}
                  className={
                    hoveredItem?.kind === 'player' && hoveredItem.playerId === player.playerId
                      ? styles.hoveredNetworkNode
                      : ''
                  }
                  tabIndex={0}
                  role="img"
                  aria-label={t('match_stats.network_player_aria_label', {
                    player: player.name,
                    team: team.abbreviation,
                    position: player.position,
                  })}
                  onPointerEnter={() => setHoveredItem({ kind: 'player', playerId: player.playerId })}
                  onPointerLeave={() => setHoveredItem(null)}
                  onFocus={() => {
                    setTooltipAnchor('top-right');
                    setHoveredItem({ kind: 'player', playerId: player.playerId });
                  }}
                  onBlur={() => setHoveredItem(null)}
                >
                  <circle
                    className={player.side === 'home' ? styles.homeNetworkNode : styles.awayNetworkNode}
                    cx={position.x}
                    cy={position.y}
                    r="21"
                  />
                  {headshotUrl ? (
                    <image
                      className={styles.networkPortrait}
                      href={headshotUrl}
                      x={position.x - 19}
                      y={position.y - 19}
                      width="38"
                      height="38"
                      preserveAspectRatio="xMidYMin slice"
                      clipPath={`url(#passing-portrait-${index})`}
                      aria-hidden="true"
                    />
                  ) : null}
                  <text className={styles.networkPlayerLabel} x={position.x} y={position.y + 37} textAnchor="middle">
                    {player.name}
                  </text>
                </g>
              );
            })}
          </svg>
          {hoveredLink && hoveredPasser && hoveredReceiver && hoveredLinkTeam ? (
            <div
              className={styles.networkHoverCard}
              data-anchor={tooltipAnchor}
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <strong className={styles.networkHoverTitle}>
                {hoveredPasser.name} <span aria-hidden="true">→</span> {hoveredReceiver.name}
              </strong>
              <span
                className={
                  hoveredLinkTeam.teamId === simulation.teams.home.teamId ? styles.homeLegend : styles.awayLegend
                }
              >
                {hoveredLinkTeam.abbreviation}
              </span>
              <div className={styles.networkHoverStat}>
                <strong>{hoveredLink.count}</strong>
                <span>{t('match_stats.hover_completed_passes')}</span>
              </div>
            </div>
          ) : hoveredPlayer ? (
            <div
              className={styles.networkHoverCard}
              data-anchor={tooltipAnchor}
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              <strong className={styles.networkHoverTitle}>{hoveredPlayer.name}</strong>
              <span>
                {hoveredPlayer.side === 'home'
                  ? simulation.teams.home.abbreviation
                  : simulation.teams.away.abbreviation}
                {' · '}
                {hoveredPlayer.position}
                {hoveredPlayer.number ? ` · #${hoveredPlayer.number}` : ''}
              </span>
              <div className={styles.networkHoverStats}>
                <div className={styles.networkHoverStat}>
                  <strong>{passTotals.get(hoveredPlayer.playerId)?.sent ?? 0}</strong>
                  <span>{t('match_stats.hover_passes_sent')}</span>
                </div>
                <div className={styles.networkHoverStat}>
                  <strong>{passTotals.get(hoveredPlayer.playerId)?.received ?? 0}</strong>
                  <span>{t('match_stats.hover_passes_received')}</span>
                </div>
              </div>
            </div>
          ) : null}
        </div>
      ) : (
        <p className={styles.emptyNetwork}>{t('match_stats.no_pass_connections')}</p>
      )}
    </Card>
  );
}

export default function MatchStats() {
  const { matchId = '' } = useParams();
  const navigate = useNavigate();
  const { t, locale } = useTranslation();
  const activeSession = useSessionStore(
    (state) => state.recentSessions.find((session) => session.sessionHash === state.activeSessionHash) ?? null,
  );
  const query = useQuery({
    queryKey: ['match-stats', activeSession?.sessionHash, activeSession?.userId, matchId],
    queryFn: ({ signal }) => {
      if (!activeSession) throw new Error('No active session');
      return simulationService.getSimulation({
        matchId,
        sessionHash: activeSession.sessionHash,
        signal,
      });
    },
    enabled: Boolean(activeSession && matchId),
    retry: false,
  });
  const simulation = query.data;
  const stats = useMemo(() => (simulation ? deriveMatchStats(simulation) : null), [simulation]);
  const trophies = useMemo(
    () => (simulation && stats ? deriveMatchTrophies(simulation, stats) : []),
    [simulation, stats],
  );
  const [selectedPlayerId, setSelectedPlayerId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<'overview' | 'players' | 'heatmaps'>('overview');
  const [showHeatmap, setShowHeatmap] = useState(false);
  const [heatmapMode, setHeatmapMode] = useState<HeatmapLayerMode>('both');
  const [teamFilter, setTeamFilter] = useState<'all' | 'home' | 'away'>('all');
  const [sortKey, setSortKey] = useState<BoxScoreSortKey>('points');
  const [sortDirection, setSortDirection] = useState<'desc' | 'asc'>('desc');
  const selectedPlayerStats =
    stats?.players.find((row) => row.player.playerId === selectedPlayerId) ?? stats?.players[0] ?? null;
  const homeTeam = simulation?.teams.home;
  const awayTeam = simulation?.teams.away;
  const homeStats = homeTeam && stats ? stats.teams[homeTeam.teamId] : null;
  const awayStats = awayTeam && stats ? stats.teams[awayTeam.teamId] : null;

  if (!activeSession) {
    return (
      <main className={styles.page}>
        <Card className={styles.messageCard}>
          <p>{t('match_stats.no_session')}</p>
        </Card>
      </main>
    );
  }

  if (query.isLoading) {
    return (
      <main className={styles.page}>
        <p className={styles.statusMessage} role="status">
          {t('match_stats.loading')}
        </p>
      </main>
    );
  }

  if (query.isError || !simulation || !stats || !homeTeam || !awayTeam || !homeStats || !awayStats) {
    return (
      <main className={styles.page}>
        <Card className={styles.messageCard}>
          <p role="alert">{t('match_stats.load_error')}</p>
        </Card>
      </main>
    );
  }

  const comparisonRows = [
    {
      label: t('match_stats.points'),
      home: String(homeStats.points),
      away: String(awayStats.points),
    },
    {
      label: t('match_stats.field_goals'),
      home: fieldGoalLine(homeStats.fieldGoalsMade, homeStats.fieldGoalsAttempted, locale),
      away: fieldGoalLine(awayStats.fieldGoalsMade, awayStats.fieldGoalsAttempted, locale),
    },
    {
      label: t('match_stats.three_pointers'),
      home: fieldGoalLine(homeStats.threePointersMade, homeStats.threePointersAttempted, locale),
      away: fieldGoalLine(awayStats.threePointersMade, awayStats.threePointersAttempted, locale),
    },
    {
      label: t('match_stats.passes_completed'),
      home: String(homeStats.passesCompleted),
      away: String(awayStats.passesCompleted),
    },
    {
      label: t('match_stats.turnovers'),
      home: String(homeStats.turnovers),
      away: String(awayStats.turnovers),
    },
    {
      label: t('match_stats.fouls'),
      home: String(homeStats.fouls),
      away: String(awayStats.fouls),
    },
    {
      label: t('match_stats.team_rebound_events'),
      home: String(homeStats.rebounds),
      away: String(awayStats.rebounds),
    },
    {
      label: t('match_stats.possession_steps'),
      home: `${homeStats.possessionShare.toLocaleString(locale, { maximumFractionDigits: 1 })}%`,
      away: `${awayStats.possessionShare.toLocaleString(locale, { maximumFractionDigits: 1 })}%`,
    },
  ];

  const selectedPlayer = selectedPlayerStats?.player;
  const selectedPlayerTeam = selectedPlayer ? (selectedPlayer.teamId === homeTeam.teamId ? homeTeam : awayTeam) : null;
  const homeWon = simulation.summary.winnerTeamId === homeTeam.teamId;
  const awayWon = simulation.summary.winnerTeamId === awayTeam.teamId;

  const toggleSort = (key: BoxScoreSortKey) => {
    if (sortKey === key) {
      setSortDirection((dir) => (dir === 'desc' ? 'asc' : 'desc'));
    } else {
      setSortKey(key);
      setSortDirection('desc');
    }
  };

  const sortValue = (row: PlayerMatchStats, key: BoxScoreSortKey): number => {
    if (key === 'fgPct') return row.fieldGoalsAttempted ? row.fieldGoalsMade / row.fieldGoalsAttempted : -1;
    if (key === 'threePct') return row.threePointersAttempted ? row.threePointersMade / row.threePointersAttempted : -1;
    return row[key];
  };

  const filteredBoxScoreRows = stats.players
    .filter((row) => teamFilter === 'all' || row.player.side === teamFilter)
    .sort((left, right) => {
      const diff = sortValue(right, sortKey) - sortValue(left, sortKey);
      const signed = sortDirection === 'desc' ? diff : -diff;
      return signed || right.points - left.points || left.player.name.localeCompare(right.player.name);
    });

  const maxPoints = Math.max(1, ...filteredBoxScoreRows.map((row) => row.points));
  const maxRebounds = Math.max(1, ...filteredBoxScoreRows.map((row) => row.rebounds));
  const maxAssists = Math.max(1, ...filteredBoxScoreRows.map((row) => row.assists));
  const maxSteals = Math.max(1, ...filteredBoxScoreRows.map((row) => row.steals));
  const filteredTeamStats = teamFilter === 'home' ? homeStats : teamFilter === 'away' ? awayStats : null;
  const filteredTeamSteals = filteredBoxScoreRows.reduce((sum, row) => sum + row.steals, 0);
  const filteredTeamAssists = filteredBoxScoreRows.reduce((sum, row) => sum + row.assists, 0);

  const openPlayerHeatmap = (playerId: string) => {
    setSelectedPlayerId(playerId);
    setShowHeatmap(true);
    setActiveTab('heatmaps');
  };

  const sortableColumns: { key: BoxScoreSortKey; label: string }[] = [
    { key: 'points', label: t('match_stats.points') },
    { key: 'fgPct', label: t('match_stats.field_goals') },
    { key: 'threePct', label: t('match_stats.three_pointers') },
    { key: 'rebounds', label: t('match_stats.rebounds') },
    { key: 'assists', label: t('match_stats.assists') },
    { key: 'steals', label: t('match_stats.steals') },
    { key: 'passesCompleted', label: t('match_stats.passes_completed') },
    { key: 'turnovers', label: t('match_stats.turnovers') },
    { key: 'fouls', label: t('match_stats.fouls') },
  ];

  return (
    <main className={styles.page}>
      <header className={styles.matchHeader}>
        <div className={styles.matchHeaderActions}>
          <Button
            variant="outline"
            size="sm"
            icon={<ArrowLeft size={14} aria-hidden="true" />}
            onClick={() => navigate('/bracket-tree')}
          >
            {t('match_stats.back_to_bracket')}
          </Button>
          <Button
            variant="outline"
            size="sm"
            icon={<Play size={14} aria-hidden="true" />}
            onClick={() => navigate(`/matches/${matchId}`)}
          >
            {t('match_stats.watch_replay')}
          </Button>
        </div>
        <div className={styles.matchScoreStrip}>
          <div
            className={`${styles.matchHeaderTeam} ${styles.matchHeaderHome} ${homeWon ? styles.matchHeaderWinner : ''}`}
          >
            <NbaImage
              kind="team"
              nbaId={homeTeam.nbaTeamId}
              alt={`${homeTeam.name} logo`}
              fallback={homeTeam.abbreviation}
              className={styles.matchHeaderLogo}
            />
            <span className={styles.matchHeaderTeamName}>{homeTeam.name}</span>
            <strong className={styles.matchHeaderScore}>{simulation.summary.homeScore}</strong>
          </div>
          <span className={styles.matchHeaderBadge}>
            {t(
              simulation.simulation.overtimeIterations > 0
                ? 'match_broadcast.victory.eyebrow_ot'
                : 'match_broadcast.victory.eyebrow',
            )}
          </span>
          <div
            className={`${styles.matchHeaderTeam} ${styles.matchHeaderAway} ${awayWon ? styles.matchHeaderWinner : ''}`}
          >
            <strong className={styles.matchHeaderScore}>{simulation.summary.awayScore}</strong>
            <span className={styles.matchHeaderTeamName}>{awayTeam.name}</span>
            <NbaImage
              kind="team"
              nbaId={awayTeam.nbaTeamId}
              alt={`${awayTeam.name} logo`}
              fallback={awayTeam.abbreviation}
              className={styles.matchHeaderLogo}
            />
          </div>
        </div>
      </header>

      <div className={styles.statsTabs} role="tablist" aria-label={t('match_stats.label')}>
        {[
          { value: 'overview' as const, label: t('match_stats.tab_overview') },
          { value: 'players' as const, label: t('match_stats.tab_players') },
          { value: 'heatmaps' as const, label: t('match_stats.tab_heatmaps') },
        ].map((tab, index, tabs) => (
          <button
            key={tab.value}
            id={`match-stats-tab-${tab.value}`}
            className={styles.statsTab}
            type="button"
            role="tab"
            aria-selected={activeTab === tab.value}
            aria-controls={`match-stats-panel-${tab.value}`}
            tabIndex={activeTab === tab.value ? 0 : -1}
            onClick={() => setActiveTab(tab.value)}
            onKeyDown={(event) => {
              let nextIndex = index;
              if (event.key === 'ArrowRight') nextIndex = (index + 1) % tabs.length;
              else if (event.key === 'ArrowLeft') nextIndex = (index - 1 + tabs.length) % tabs.length;
              else if (event.key === 'Home') nextIndex = 0;
              else if (event.key === 'End') nextIndex = tabs.length - 1;
              else return;

              event.preventDefault();
              const nextTab = tabs[nextIndex];
              if (!nextTab) return;
              setActiveTab(nextTab.value);
              window.requestAnimationFrame(() => document.getElementById(`match-stats-tab-${nextTab.value}`)?.focus());
            }}
          >
            {tab.label}
          </button>
        ))}
      </div>

      <section
        id="match-stats-panel-overview"
        className={styles.tabPanel}
        role="tabpanel"
        aria-labelledby="match-stats-tab-overview"
        tabIndex={activeTab === 'overview' ? 0 : -1}
        hidden={activeTab !== 'overview'}
      >
        {activeTab === 'overview' && trophies.length ? (
          <section className={styles.awardsSection} aria-label={t('trophies.section_title')}>
            <div className={styles.sectionHeading}>
              <div>
                <h2>{t('trophies.section_title')}</h2>
                <p>{t('trophies.section_subtitle')}</p>
              </div>
            </div>
            <TrophyShowcase trophies={trophies} variant="full" />
          </section>
        ) : null}
        {activeTab === 'overview' ? (
          <div className={styles.dashboardGrid}>
            <Card className={styles.section}>
              <div className={styles.sectionHeading}>
                <div>
                  <h2>{t('match_stats.team_comparison')}</h2>
                  <p>{t('match_stats.team_comparison_note')}</p>
                </div>
              </div>
              <div className={styles.comparisonTableWrap}>
                <table className={styles.comparisonTable}>
                  <thead>
                    <tr>
                      <th scope="col">{homeTeam.abbreviation}</th>
                      <th scope="col">{t('match_stats.stat')}</th>
                      <th scope="col">{awayTeam.abbreviation}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {comparisonRows.map((row) => (
                      <tr key={row.label}>
                        <td>{row.home}</td>
                        <th scope="row">{row.label}</th>
                        <td>{row.away}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </Card>
            <ScoreProgression simulation={simulation} t={t} />
            <LeadMarginChart simulation={simulation} t={t} />
            <PassingNetworkChart simulation={simulation} players={stats.players.map((row) => row.player)} t={t} />
          </div>
        ) : null}
        {activeTab === 'overview' ? <p className={styles.dataNote}>{t('match_stats.data_note')}</p> : null}
      </section>

      <section
        id="match-stats-panel-players"
        className={styles.tabPanel}
        role="tabpanel"
        aria-labelledby="match-stats-tab-players"
        tabIndex={activeTab === 'players' ? 0 : -1}
        hidden={activeTab !== 'players'}
      >
        {activeTab === 'players' ? (
          <Card className={styles.boxScoreCard}>
            <div className={styles.boxScoreToolbar}>
              <div className={styles.teamFilterGroup} role="group" aria-label={t('match_stats.team')}>
                {[
                  { value: 'all' as const, label: t('match_stats.filter_all_teams') },
                  { value: 'home' as const, label: homeTeam.name },
                  { value: 'away' as const, label: awayTeam.name },
                ].map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    className={`${styles.filterPill} ${teamFilter === option.value ? styles.filterPillActive : ''}`}
                    aria-pressed={teamFilter === option.value}
                    onClick={() => setTeamFilter(option.value)}
                  >
                    {option.label}
                  </button>
                ))}
              </div>
              <span className={styles.boxScoreHint}>{t('match_stats.click_player_heatmap')}</span>
            </div>
            <div className={styles.playerTableWrap}>
              <table className={styles.playerTable}>
                <thead>
                  <tr>
                    <th scope="col">{t('match_stats.player')}</th>
                    {sortableColumns.map((column) => {
                      const active = sortKey === column.key;
                      return (
                        <th key={column.key} scope="col" className={styles.numericCol}>
                          <button
                            type="button"
                            className={`${styles.sortButton} ${active ? styles.sortButtonActive : ''}`}
                            onClick={() => toggleSort(column.key)}
                          >
                            <span>{column.label}</span>
                            {active ? (
                              sortDirection === 'desc' ? (
                                <ArrowDown size={12} aria-hidden="true" />
                              ) : (
                                <ArrowUp size={12} aria-hidden="true" />
                              )
                            ) : null}
                          </button>
                        </th>
                      );
                    })}
                  </tr>
                </thead>
                <tbody>
                  {filteredBoxScoreRows.map((row) => (
                    <tr
                      key={row.player.playerId}
                      className={styles.clickableRow}
                      onClick={() => openPlayerHeatmap(row.player.playerId)}
                    >
                      <td data-label={t('match_stats.player')}>
                        <div className={styles.tablePlayerCell}>
                          <NbaImage
                            kind="player"
                            nbaId={row.player.nbaPlayerId}
                            alt=""
                            fallback={row.player.name}
                            className={styles.tablePlayerAvatar}
                          />
                          <div className={styles.tablePlayerMeta}>
                            <strong>{row.player.name}</strong>
                            <span className={styles.tablePlayerSub}>
                              <span
                                className={`${styles.teamChip} ${
                                  row.player.side === 'home' ? styles.teamChipHome : styles.teamChipAway
                                }`}
                              >
                                {row.player.side === 'home' ? homeTeam.abbreviation : awayTeam.abbreviation}
                              </span>
                              <span>{row.player.position}</span>
                            </span>
                          </div>
                        </div>
                      </td>
                      <td
                        className={`${styles.numericCol} ${styles.pointsCell} ${row.points === maxPoints ? styles.statLeader : ''}`}
                        data-label={t('match_stats.points')}
                      >
                        {row.points}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.field_goals')}>
                        {fieldGoalLine(row.fieldGoalsMade, row.fieldGoalsAttempted, locale)}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.threePointersAttempted === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.three_pointers')}
                      >
                        {fieldGoalLine(row.threePointersMade, row.threePointersAttempted, locale)}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.rebounds === maxRebounds ? styles.statLeader : ''} ${row.rebounds === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.rebounds')}
                      >
                        {row.rebounds}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.assists === maxAssists ? styles.statLeader : ''} ${row.assists === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.assists')}
                      >
                        {row.assists}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.steals === maxSteals ? styles.statLeader : ''} ${row.steals === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.steals')}
                      >
                        {row.steals}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.passesCompleted === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.passes_completed')}
                      >
                        {row.passesCompleted}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.turnovers === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.turnovers')}
                      >
                        {row.turnovers}
                      </td>
                      <td
                        className={`${styles.numericCol} ${row.fouls === 0 ? styles.statMuted : ''}`}
                        data-label={t('match_stats.fouls')}
                      >
                        {row.fouls}
                      </td>
                    </tr>
                  ))}
                </tbody>
                {filteredTeamStats ? (
                  <tfoot>
                    <tr className={styles.totalsRow}>
                      <td data-label={t('match_stats.team')}>{t('match_stats.team_totals')}</td>
                      <td className={styles.numericCol} data-label={t('match_stats.points')}>
                        {filteredTeamStats.points}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.field_goals')}>
                        {fieldGoalLine(filteredTeamStats.fieldGoalsMade, filteredTeamStats.fieldGoalsAttempted, locale)}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.three_pointers')}>
                        {fieldGoalLine(
                          filteredTeamStats.threePointersMade,
                          filteredTeamStats.threePointersAttempted,
                          locale,
                        )}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.rebounds')}>
                        {filteredTeamStats.rebounds}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.assists')}>
                        {filteredTeamAssists}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.steals')}>
                        {filteredTeamSteals}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.passes_completed')}>
                        {filteredTeamStats.passesCompleted}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.turnovers')}>
                        {filteredTeamStats.turnovers}
                      </td>
                      <td className={styles.numericCol} data-label={t('match_stats.fouls')}>
                        {filteredTeamStats.fouls}
                      </td>
                    </tr>
                  </tfoot>
                ) : null}
              </table>
            </div>
          </Card>
        ) : null}
      </section>

      <section
        id="match-stats-panel-heatmaps"
        className={styles.tabPanel}
        role="tabpanel"
        aria-labelledby="match-stats-tab-heatmaps"
        tabIndex={activeTab === 'heatmaps' ? 0 : -1}
        hidden={activeTab !== 'heatmaps'}
      >
        {activeTab === 'heatmaps' ? (
          showHeatmap && selectedPlayerStats && selectedPlayer && selectedPlayerTeam ? (
            <Card className={styles.heatmapContainer}>
              <div className={styles.playerSwitcherStrip}>
                <Button variant="outline" size="sm" onClick={() => setShowHeatmap(false)}>
                  {t('match_stats.back_to_lineups')}
                </Button>
                <div className={styles.playerSwitcherList}>
                  {stats.players.map((row) => (
                    <button
                      key={row.player.playerId}
                      type="button"
                      className={`${styles.playerSwitchPill} ${
                        row.player.playerId === selectedPlayer.playerId ? styles.playerSwitchPillActive : ''
                      } ${row.player.side === 'home' ? styles.playerSwitchHome : styles.playerSwitchAway}`}
                      onClick={() => setSelectedPlayerId(row.player.playerId)}
                    >
                      <NbaImage
                        kind="player"
                        nbaId={row.player.nbaPlayerId}
                        alt=""
                        fallback={row.player.name}
                        className={styles.playerSwitchAvatar}
                      />
                      <span>{row.player.name.split(/\s+/).slice(-1)[0]}</span>
                    </button>
                  ))}
                </div>
              </div>

              <div className={styles.heatmapLayout}>
                <aside
                  className={`${styles.playerDetails} ${
                    selectedPlayer.side === 'home' ? styles.homePlayerDetails : styles.awayPlayerDetails
                  }`}
                >
                  <NbaImage
                    kind="player"
                    nbaId={selectedPlayer.nbaPlayerId}
                    alt={selectedPlayer.name}
                    fallback={selectedPlayer.name}
                    size="profile"
                    className={styles.detailPortrait}
                  />
                  <div className={styles.detailPlayerName}>
                    <h2>{selectedPlayer.name}</h2>
                    <span>{selectedPlayer.position}</span>
                  </div>
                  <div className={styles.detailTeam}>
                    <NbaImage
                      kind="team"
                      nbaId={selectedPlayerTeam.nbaTeamId}
                      alt={`${selectedPlayerTeam.name} logo`}
                      fallback={selectedPlayerTeam.abbreviation}
                      className={styles.detailTeamLogo}
                    />
                    <span>{selectedPlayerTeam.name}</span>
                  </div>
                  <div className={styles.detailStats}>
                    <div>
                      <strong>{selectedPlayerStats.points}</strong>
                      <span>{t('match_stats.points')}</span>
                    </div>
                    <div>
                      <strong>
                        {fieldGoalLine(
                          selectedPlayerStats.fieldGoalsMade,
                          selectedPlayerStats.fieldGoalsAttempted,
                          locale,
                        )}
                      </strong>
                      <span>{t('match_stats.field_goals')}</span>
                    </div>
                    <div>
                      <strong>
                        {fieldGoalLine(
                          selectedPlayerStats.threePointersMade,
                          selectedPlayerStats.threePointersAttempted,
                          locale,
                        )}
                      </strong>
                      <span>{t('match_stats.three_pointers')}</span>
                    </div>
                    <div>
                      <strong>{selectedPlayerStats.rebounds}</strong>
                      <span>{t('match_stats.rebounds')}</span>
                    </div>
                    <div>
                      <strong>{selectedPlayerStats.assists}</strong>
                      <span>{t('match_stats.assists')}</span>
                    </div>
                    <div>
                      <strong>{selectedPlayerStats.steals}</strong>
                      <span>{t('match_stats.steals')}</span>
                    </div>
                    <div>
                      <strong>{selectedPlayerStats.passesCompleted}</strong>
                      <span>{t('match_stats.passes_completed')}</span>
                    </div>
                    <div>
                      <strong>{selectedPlayerStats.turnovers}</strong>
                      <span>{t('match_stats.turnovers')}</span>
                    </div>
                  </div>
                </aside>
                <section className={styles.heatmapVisualization}>
                  <div className={styles.sectionHeading}>
                    <div>
                      <h2>{t('match_stats.player_activity')}</h2>
                      <p>{t('match_stats.heatmap_note')}</p>
                    </div>
                    <div className={styles.heatmapModeGroup} role="group">
                      {(
                        [
                          ['both', 'match_stats.heatmap_mode_both'],
                          ['heat', 'match_stats.heatmap_mode_heat'],
                          ['shots', 'match_stats.heatmap_mode_shots'],
                        ] as const
                      ).map(([modeValue, labelKey]) => (
                        <button
                          key={modeValue}
                          type="button"
                          className={`${styles.filterPill} ${heatmapMode === modeValue ? styles.filterPillActive : ''}`}
                          aria-pressed={heatmapMode === modeValue}
                          onClick={() => setHeatmapMode(modeValue)}
                        >
                          {t(labelKey)}
                        </button>
                      ))}
                    </div>
                  </div>
                  <CourtHeatmap
                    simulation={simulation}
                    player={selectedPlayer}
                    description={t('match_stats.heatmap_description')}
                    mode={heatmapMode}
                    t={t}
                    large
                  />
                </section>
              </div>
            </Card>
          ) : (
            <PlayerRoster
              players={stats.players}
              homeTeam={homeTeam}
              awayTeam={awayTeam}
              selectedPlayerId={selectedPlayerStats?.player.playerId ?? null}
              onSelect={(playerId) => {
                setSelectedPlayerId(playerId);
                setShowHeatmap(true);
              }}
              t={t}
            />
          )
        ) : null}
      </section>
    </main>
  );
}
