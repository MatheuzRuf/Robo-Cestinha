"""Commentary generation endpoint."""

from typing import Annotated

from fastapi import APIRouter, Depends

from app.api.factories import ServiceFactory
from app.api.schemas.commentary import (
    CommentaryFrameResponse,
    GenerateCommentaryBatchRequest,
    GenerateCommentaryBatchResponse,
)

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
