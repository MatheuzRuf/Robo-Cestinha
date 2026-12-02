from collections import OrderedDict

import pytest
from app.domain.commentary.tts_service import (
    DEFAULT_VOICES_BY_LOCALE,
    CommentaryTtsService,
    TtsSynthesisError,
)


class _FakeCommunicate:
    def __init__(self, chunks: list[dict[str, object]], calls: list[tuple[str, str]]):
        self._chunks = chunks
        self._calls = calls

    def __call__(self, text: str, voice: str, **_kwargs: object) -> "_FakeCommunicate":
        self._calls.append((text, voice))
        return self

    async def stream(self):
        for chunk in self._chunks:
            yield chunk


@pytest.mark.asyncio
async def test_synthesize_uses_locale_voice_and_caches_result():
    calls: list[tuple[str, str]] = []
    factory = _FakeCommunicate(
        chunks=[
            {"type": "WordBoundary", "text": "Three"},
            {"type": "audio", "data": b"ID3-audio-chunk-1"},
            {"type": "audio", "data": b"-chunk-2"},
        ],
        calls=calls,
    )
    service = CommentaryTtsService(
        communicate_factory=factory,
        cache=OrderedDict(),
    )

    first = await service.synthesize("  **Deep**   three!  ", "pt-BR")
    second = await service.synthesize("Deep three!", "pt-BR")

    assert first == b"ID3-audio-chunk-1-chunk-2"
    assert second == first
    assert calls == [("Deep three!", DEFAULT_VOICES_BY_LOCALE["pt-BR"])]


@pytest.mark.asyncio
async def test_synthesize_rejects_empty_text():
    service = CommentaryTtsService(cache=OrderedDict())

    with pytest.raises(TtsSynthesisError):
        await service.synthesize("   ***  ", "en-US")


@pytest.mark.asyncio
async def test_synthesize_raises_when_stream_has_no_audio():
    calls: list[tuple[str, str]] = []
    factory = _FakeCommunicate(chunks=[{"type": "WordBoundary"}], calls=calls)
    service = CommentaryTtsService(communicate_factory=factory, cache=OrderedDict())

    with pytest.raises(TtsSynthesisError):
        await service.synthesize("Big block at the rim!", "en-US")


def test_sanitize_expands_tts_unfriendly_symbols_and_abbreviations():
    en_clean = CommentaryTtsService.sanitize_text(
        "Lakers lead 24-20 in Q3 with ~4 min left — huge 3PT!", "en-US"
    )
    assert "~" not in en_clean
    assert "24 to 20" in en_clean
    assert "third quarter" in en_clean
    assert "about 4 minutes" in en_clean
    assert "three-pointer" in en_clean

    pt_clean = CommentaryTtsService.sanitize_text(
        "Placar 18-16 no Q4 com ~2 min restantes!", "pt-BR"
    )
    assert "~" not in pt_clean
    assert "18 a 16" in pt_clean
    assert "quarto quarto" in pt_clean
    assert "cerca de 2 minutos" in pt_clean
