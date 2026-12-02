import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { sessionStorage } from '../lib/storage/sessionStorage';
import { bracketService, BracketServiceError } from '../services/bracketService';
import type { BracketContext, BracketSnapshot } from '../types/bracket';

type BracketStatus = 'idle' | 'loading' | 'ready' | 'error';
export type MatchSide = 'home' | 'away';

interface BracketStoreState {
  sessionHash: string | null;
  userId: string | null;
  bracket: BracketSnapshot | null;
  status: BracketStatus;
  isGenerating: boolean;
  errorKey: string | null;
  legendsSidesBySessionHash: Record<string, Record<string, MatchSide[]>>;
  loadBracket: (context: BracketContext) => Promise<void>;
  generateBracket: (context: BracketContext) => Promise<void>;
  toggleLegendsSide: (sessionHash: string, matchId: string, side: MatchSide) => void;
  reset: () => void;
}

let loadSequence = 0;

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
      legendsSidesBySessionHash: {},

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

      toggleLegendsSide(sessionHash, matchId, side) {
        set((state) => {
          const currentSides = state.legendsSidesBySessionHash[sessionHash]?.[matchId] ?? [];
          const nextSides = currentSides.includes(side)
            ? currentSides.filter((currentSide) => currentSide !== side)
            : [...currentSides, side];
          const sortedSides = (['home', 'away'] as const).filter((currentSide) => nextSides.includes(currentSide));

          return {
            legendsSidesBySessionHash: {
              ...state.legendsSidesBySessionHash,
              [sessionHash]: {
                ...state.legendsSidesBySessionHash[sessionHash],
                [matchId]: sortedSides,
              },
            },
          };
        });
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
        legendsSidesBySessionHash: state.legendsSidesBySessionHash,
      }),
    },
  ),
);
