import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { sessionStorage } from '../lib/storage/sessionStorage';
import { bracketService, BracketServiceError } from '../services/bracketService';
import type { BracketContext, BracketSnapshot } from '../types/bracket';

type BracketStatus = 'idle' | 'loading' | 'ready' | 'error';
export type MatchSide = 'home' | 'away';
export type LegendsMode = 'heuristic' | 'legends_ev' | 'legends_rl';
export type LegendsPolicies = Partial<Record<MatchSide, Exclude<LegendsMode, 'heuristic'>>>;
type LegendsModes = Partial<Record<MatchSide, LegendsMode>>;
type LegendsModesBySession = Record<string, Record<string, LegendsModes>>;

interface BracketStoreState {
  sessionHash: string | null;
  userId: string | null;
  bracket: BracketSnapshot | null;
  status: BracketStatus;
  isGenerating: boolean;
  errorKey: string | null;
  legendsModesBySessionHash: LegendsModesBySession;
  loadBracket: (context: BracketContext) => Promise<void>;
  generateBracket: (context: BracketContext) => Promise<void>;
  cycleLegendsMode: (sessionHash: string, matchId: string, side: MatchSide) => void;
  setLegendsMode: (sessionHash: string, matchId: string, side: MatchSide, mode: LegendsMode) => void;
  reset: () => void;
}

let loadSequence = 0;
const LEGENDS_MODE_CYCLE: readonly LegendsMode[] = ['heuristic', 'legends_ev', 'legends_rl'];

export function getLegendsPolicies(modes: LegendsModes): LegendsPolicies {
  const policies: LegendsPolicies = {};
  if (modes.home === 'legends_ev' || modes.home === 'legends_rl') {
    policies.home = modes.home;
  }
  if (modes.away === 'legends_ev' || modes.away === 'legends_rl') {
    policies.away = modes.away;
  }
  return policies;
}

function migrateLegacySelections(
  persistedState: unknown,
  version: number,
): Partial<BracketStoreState> {
  if (!persistedState || typeof persistedState !== 'object') return {};
  const storedState = persistedState as {
    legendsModesBySessionHash?: LegendsModesBySession;
    legendsSidesBySessionHash?: Record<string, Record<string, MatchSide[]>>;
  };
  if (version > 0) {
    return { legendsModesBySessionHash: storedState.legendsModesBySessionHash ?? {} };
  }

  const legacySelections = storedState.legendsSidesBySessionHash ?? {};
  const legendsModesBySessionHash: LegendsModesBySession = {};
  for (const [sessionHash, matches] of Object.entries(legacySelections)) {
    legendsModesBySessionHash[sessionHash] = {};
    for (const [matchId, sides] of Object.entries(matches)) {
      const modes: LegendsModes = {};
      for (const side of sides) {
        modes[side] = 'legends_ev';
      }
      legendsModesBySessionHash[sessionHash][matchId] = modes;
    }
  }
  return { legendsModesBySessionHash };
}

function getErrorKey(error: unknown, action: 'load' | 'generate') {
  if (!(error instanceof BracketServiceError)) {
    return action === 'load' ? 'bracket_tree.errors.load_failed' : 'bracket_tree.errors.generate_failed';
  }

  switch (error.message) {
    case 'session_not_found':
      return 'bracket_tree.errors.session_not_found';
    case 'bracket_already_generated':
      return 'bracket_tree.errors.already_generated';
    default:
      return action === 'load' ? 'bracket_tree.errors.load_failed' : 'bracket_tree.errors.generate_failed';
  }
}

export const useBracketStore = create<BracketStoreState>()(
  persist(
    (set, get) => ({
      sessionHash: null,
      userId: null,
      bracket: null,
      status: 'idle',
      isGenerating: false,
      errorKey: null,
      legendsModesBySessionHash: {},

      async loadBracket(context) {
        const sequence = ++loadSequence;
        const sameContext = get().sessionHash === context.sessionHash && get().userId === context.userId;
        set({
          sessionHash: context.sessionHash,
          userId: context.userId,
          bracket: sameContext ? get().bracket : null,
          status: 'loading',
          errorKey: null,
        });

        try {
          const bracket = await bracketService.getBracket(context);
          if (sequence !== loadSequence) return;
          set({ bracket, status: 'ready' });
        } catch (error) {
          if (sequence !== loadSequence) return;
          set({ status: 'error', errorKey: getErrorKey(error, 'load') });
        }
      },

      async generateBracket(context) {
        if (get().sessionHash !== context.sessionHash || get().userId !== context.userId || get().isGenerating) {
          return;
        }

        set({ isGenerating: true, errorKey: null });
        try {
          const bracket = await bracketService.generateBracket(context);
          if (get().sessionHash !== context.sessionHash || get().userId !== context.userId) return;
          set({ bracket, status: 'ready' });
        } catch (error) {
          if (get().sessionHash !== context.sessionHash || get().userId !== context.userId) return;
          set({ errorKey: getErrorKey(error, 'generate') });
        } finally {
          if (get().sessionHash === context.sessionHash && get().userId === context.userId) {
            set({ isGenerating: false });
          }
        }
      },

      cycleLegendsMode(sessionHash, matchId, side) {
        set((state) => {
          const currentMode =
            state.legendsModesBySessionHash[sessionHash]?.[matchId]?.[side] ?? 'heuristic';
          const currentIndex = LEGENDS_MODE_CYCLE.indexOf(currentMode);
          const nextMode = LEGENDS_MODE_CYCLE[(currentIndex + 1) % LEGENDS_MODE_CYCLE.length];

          return {
            legendsModesBySessionHash: {
              ...state.legendsModesBySessionHash,
              [sessionHash]: {
                ...state.legendsModesBySessionHash[sessionHash],
                [matchId]: {
                  ...state.legendsModesBySessionHash[sessionHash]?.[matchId],
                  [side]: nextMode,
                },
              },
            },
          };
        });
      },

      setLegendsMode(sessionHash, matchId, side, mode) {
        set((state) => ({
          legendsModesBySessionHash: {
            ...state.legendsModesBySessionHash,
            [sessionHash]: {
              ...state.legendsModesBySessionHash[sessionHash],
              [matchId]: {
                ...state.legendsModesBySessionHash[sessionHash]?.[matchId],
                [side]: mode,
              },
            },
          },
        }));
      },

      reset() {
        loadSequence += 1;
        set({
          sessionHash: null,
          userId: null,
          bracket: null,
          status: 'idle',
          isGenerating: false,
          errorKey: null,
        });
      },
    }),
    {
      name: 'robo-cestinha-legends-selection',
      storage: createJSONStorage(() => sessionStorage),
      partialize: (state) => ({
        legendsModesBySessionHash: state.legendsModesBySessionHash,
      }),
      version: 1,
      migrate: migrateLegacySelections,
    },
  ),
);
