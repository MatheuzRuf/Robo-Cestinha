"""API schemas for generated live-match commentary."""

import uuid
from typing import Literal

from pydantic import BaseModel, Field


class CommentaryEventSchema(BaseModel):
    """Compact event context supplied to the commentary generator."""

    f: int
    ty: str
    p: str = ""
    tm: str = ""
    pts: int | None = None
    d: str | None = None


class CommentaryScoreSchema(BaseModel):
    """Current score at the requested frame."""

    h: int
    a: int


class CommentaryStatsSchema(BaseModel):
    """Cumulative statistics at the requested frame."""

    sc: CommentaryScoreSchema
    teams: dict[str, str] | None = None
    tf: dict[str, int]
    pp: dict[str, int]
    pf: dict[str, int] = Field(default_factory=dict)


class CommentaryFactSchema(BaseModel):
    """Precomputed, deterministic fact for one simulation frame."""

    k: Literal[
        "milestone",
        "foulTrouble",
        "top",
        "hot",
        "run",
        "cold",
        "lead",
        "close",
        "blowout",
        "endgame",
    ]
    t: str = Field(max_length=60)


class CommentarySnapshotSchema(BaseModel):
    """Recent events and current statistics for one simulation frame."""

    f: int = Field(ge=0)
    tf: int = Field(ge=1)
    phase: str | None = None
    left: str | None = None
    ev: list[CommentaryEventSchema] = Field(max_length=40)
    st: CommentaryStatsSchema
    fx: list[CommentaryFactSchema] = Field(default_factory=list, max_length=6)


class GenerateCommentaryBatchRequest(BaseModel):
    """Request payload for preloading commentary for a full simulation."""

    match_id: uuid.UUID | None = None
    snapshots: list[CommentarySnapshotSchema] = Field(max_length=250)
    recent_commentary: list[str] = Field(default_factory=list, max_length=3)
    locale: Literal["en-US", "pt-BR"] = "en-US"


class CommentaryFrameResponse(BaseModel):
    """Commentary associated with one simulation frame."""

    f: int
    c: str | None


class GenerateCommentaryBatchResponse(BaseModel):
    """Pre-generated commentary indexed by simulation frame."""

    commentaries: list[CommentaryFrameResponse]


class SynthesizeCommentaryTtsRequest(BaseModel):
    """Request payload for synthesizing live commentary text into speech."""

    text: str = Field(min_length=1, max_length=300)
    locale: Literal["en-US", "pt-BR"] = "en-US"
