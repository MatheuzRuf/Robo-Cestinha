import { NbaImage } from '../../../../components/NbaImage';
import { useTranslation } from '../../../../lib/i18n/i18n';
import styles from './MatchLoadingScreen.module.css';

export interface MatchupTeamPreview {
  name: string;
  abbreviation: string;
  nbaTeamId?: number | null;
}

export type MatchLoadingStage = 'loading' | 'simulating' | 'broadcast';

interface MatchLoadingScreenProps {
  stage: MatchLoadingStage;
  homeTeam?: MatchupTeamPreview | null;
  awayTeam?: MatchupTeamPreview | null;
}

const STAGE_ORDER: MatchLoadingStage[] = ['loading', 'simulating', 'broadcast'];

export function MatchLoadingScreen({ stage, homeTeam, awayTeam }: MatchLoadingScreenProps) {
  const { t } = useTranslation();
  const activeStageIndex = STAGE_ORDER.indexOf(stage);

  return (
    <section className={styles.overlay} role="status" aria-live="polite" aria-busy="true">
      <div className={styles.card}>
        <div className={styles.courtEmblem} aria-hidden="true">
          <svg viewBox="0 0 120 76" className={styles.courtSvg}>
            <rect x="6" y="8" width="108" height="60" rx="8" className={styles.courtOutline} />
            <line x1="60" y1="8" x2="60" y2="68" className={styles.courtLine} />
            <circle cx="60" cy="38" r="14" className={styles.courtLine} />
            <path d="M 6 20 A 22 22 0 0 1 6 56" className={styles.courtLine} />
            <path d="M 114 20 A 22 22 0 0 0 114 56" className={styles.courtLine} />
            <ellipse cx="60" cy="53" rx="11" ry="3.2" className={styles.ballShadow} />
            <g className={styles.ballGroup}>
              <circle cx="60" cy="34" r="11" className={styles.ball} />
              <path d="M 49 34 H 71" className={styles.ballSeam} />
              <path d="M 60 23 V 45" className={styles.ballSeam} />
              <path d="M 52 26 Q 58 34 52 42" className={styles.ballSeam} />
              <path d="M 68 26 Q 62 34 68 42" className={styles.ballSeam} />
            </g>
          </svg>
        </div>

        <p className={styles.eyebrow}>{t('match_broadcast.loading_screen.eyebrow')}</p>
        <h1 className={styles.headline}>{t('match_broadcast.loading_screen.headline')}</h1>

        {homeTeam && awayTeam ? (
          <div className={styles.matchup}>
            <div className={`${styles.team} ${styles.homeTeam}`}>
              <NbaImage
                kind="team"
                nbaId={homeTeam.nbaTeamId ?? null}
                alt={`${homeTeam.name} logo`}
                fallback={homeTeam.abbreviation}
                className={styles.teamLogo}
              />
              <div className={styles.teamCopy}>
                <strong>{homeTeam.name}</strong>
                <span>{homeTeam.abbreviation}</span>
              </div>
            </div>
            <span className={styles.vsBadge}>{t('match_broadcast.loading_screen.vs')}</span>
            <div className={`${styles.team} ${styles.awayTeam}`}>
              <div className={styles.teamCopy}>
                <strong>{awayTeam.name}</strong>
                <span>{awayTeam.abbreviation}</span>
              </div>
              <NbaImage
                kind="team"
                nbaId={awayTeam.nbaTeamId ?? null}
                alt={`${awayTeam.name} logo`}
                fallback={awayTeam.abbreviation}
                className={styles.teamLogo}
              />
            </div>
          </div>
        ) : null}

        <div className={styles.progressTrack} aria-hidden="true">
          <div className={styles.progressSweep} />
        </div>

        <ol className={styles.stages}>
          {STAGE_ORDER.map((step, index) => {
            const stateClass =
              index < activeStageIndex
                ? styles.stageDone
                : index === activeStageIndex
                  ? styles.stageActive
                  : styles.stagePending;
            return (
              <li key={step} className={`${styles.stageItem} ${stateClass}`}>
                <span className={styles.stageDot} aria-hidden="true" />
                <span>{t(`match_broadcast.loading_screen.stage_${step}`)}</span>
              </li>
            );
          })}
        </ol>
      </div>
    </section>
  );
}
