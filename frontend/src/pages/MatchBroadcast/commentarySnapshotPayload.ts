import { phaseForFrame, timeLeftForFrame, type CommentaryFactKind } from './factExtractor.ts';
import type { CommentarySnapshot } from './commentarySnapshot';

export type CommentarySnapshotPayload = Omit<CommentarySnapshot, 'facts' | 'topFact'> & {
  phase: string;
  left: string;
  fx: { k: CommentaryFactKind; t: string }[];
};

export function serializeCommentarySnapshot(snapshot: CommentarySnapshot): CommentarySnapshotPayload {
  return {
    f: snapshot.f,
    tf: snapshot.tf,
    phase: phaseForFrame(snapshot.f, snapshot.tf),
    left: timeLeftForFrame(snapshot.f, snapshot.tf),
    ev: snapshot.ev,
    st: snapshot.st,
    fx: snapshot.facts.map(({ kind, text }) => ({ k: kind, t: text })),
  };
}
