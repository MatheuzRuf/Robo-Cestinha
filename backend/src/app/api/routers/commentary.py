"""Commentary generation endpoint."""

from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Response

from app.api.factories import ServiceFactory
from app.api.schemas.commentary import (
    CommentaryFrameResponse,
    GenerateCommentaryBatchRequest,
    GenerateCommentaryBatchResponse,
    SynthesizeCommentaryTtsRequest,
)
from app.domain.commentary.tts_service import TtsSynthesisError

router = APIRouter()


@router.post("/batch", response_model=GenerateCommentaryBatchResponse)
async def generate_commentary_batch(
    payload: GenerateCommentaryBatchRequest,
    factory: Annotated[ServiceFactory, Depends()],
) -> GenerateCommentaryBatchResponse:
    """Pre-generate or load cached commentary for a match in batches of ten snapshots.

    Args:
        payload: Ordered list of frame-indexed snapshots and optional match id.
        factory: Factory for request-scoped application services.

    Returns:
        Commentary results associated with their simulation frames.
    """

    snapshots = [
        snapshot.model_dump(exclude_none=True) for snapshot in payload.snapshots
    ]
    commentary = await factory.commentary_service().generate_or_load_batch(
        snapshots,
        payload.recent_commentary,
        payload.locale,
        match_id=payload.match_id,
    )
    return GenerateCommentaryBatchResponse(
        commentaries=[
            CommentaryFrameResponse(f=result["f"], c=result["c"])
            for result in commentary
        ]
    )


@router.post("/tts")
async def synthesize_commentary_tts(
    payload: SynthesizeCommentaryTtsRequest,
    factory: Annotated[ServiceFactory, Depends()],
) -> Response:
    """Synthesize a commentary line into neural MP3 narration audio.

    Args:
        payload: Commentary text and target locale.
        factory: Factory for request-scoped application services.

    Returns:
        MP3 audio response streamable by the browser.

    Raises:
        HTTPException: 502 if upstream neural speech synthesis fails.
    """

    try:
        audio = await factory.commentary_tts_service().synthesize(
            payload.text,
            payload.locale,
        )
    except TtsSynthesisError as exc:
        raise HTTPException(status_code=502, detail=str(exc)) from exc

    return Response(
        content=audio,
        media_type="audio/mpeg",
        headers={"Cache-Control": "public, max-age=86400"},
    )
