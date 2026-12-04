import { MatchCard } from '../MatchCard/MatchCard';
import type { LegendsMode } from '../../../../stores/bracketStore';
import type { MatchPlaybackContext, MatchPlaybackProgress } from '../../../../lib/storage/matchPlaybackProgress';
import styles from './RoundColumn.module.css';

export interface RoundMatch {
  matchNumber: string;
  matchId: string | null;
  userTeamId: string | null;
  status: string | null;
  winnerTeamId: string | null;
  playbackContext: MatchPlaybackContext | null;
  playbackProgress: MatchPlaybackProgress | null;
  homeScore: number | null;
  awayScore: number | null;
  legendsModes: Partial<Record<'home' | 'away', LegendsMode>>;
  isSimulating: boolean;
  onCycleLegendsMode: (side: 'home' | 'away') => void;
  onQuickSimulate: () => void;
  teams: readonly [
    { id: string; name: string; abbreviation?: string | null; nba_team_id?: number | null } | null,
    { id: string; name: string; abbreviation?: string | null; nba_team_id?: number | null } | null,
  ];
}

interface RoundColumnProps {
  title: string;
  matches: RoundMatch[];
  tbdLabel: string;
}

export function RoundColumn({ title, matches, tbdLabel }: RoundColumnProps) {
  return (
    <section className={styles.column}>
      <header className={styles.heading}>
        <h2>{title}</h2>
      </header>
      <div className={styles.matches}>
        {matches.map((match) => (
          <MatchCard key={match.matchNumber} {...match} tbdLabel={tbdLabel} />
        ))}
      </div>
    </section>
  );
}
