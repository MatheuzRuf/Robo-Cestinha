"""Free neural text-to-speech synthesis for live match commentary."""

import asyncio
import re
from collections import OrderedDict
from collections.abc import Callable
from typing import Any

import edge_tts

DEFAULT_VOICES_BY_LOCALE: dict[str, str] = {
    "en-US": "en-US-GuyNeural",
    "pt-BR": "pt-BR-AntonioNeural",
}
DEFAULT_RATE = "+10%"
DEFAULT_PITCH = "+2Hz"
MAX_TEXT_CHARS = 260
SYNTHESIS_TIMEOUT_SECONDS = 10.0
MAX_CACHE_ENTRIES = 256

_MARKDOWN_PATTERN = re.compile(r"[*_#`]+")
_WHITESPACE_PATTERN = re.compile(r"\s+")
_TILDE_NUM_PATTERN = re.compile(r"~\s*(\d+)")
_APPROX_NUM_PATTERN = re.compile(r"\bapprox\.?\s*(\d+)", re.IGNORECASE)
_MIN_ABBREV_PATTERN = re.compile(r"\b(\d+)\s*mins?\.?\b", re.IGNORECASE)
_SEC_ABBREV_PATTERN = re.compile(r"\b(\d+)\s*secs?\.?\b", re.IGNORECASE)
_PTS_ABBREV_PATTERN = re.compile(r"\b(\d+)\s*pts\.?\b", re.IGNORECASE)
_QUARTER_PATTERN = re.compile(r"\bQ([1-4])\b")
_THREE_PT_PATTERN = re.compile(r"\b3\s*-?\s*pts?\b", re.IGNORECASE)
_TWO_PT_PATTERN = re.compile(r"\b2\s*-?\s*pts?\b", re.IGNORECASE)
_VS_PATTERN = re.compile(r"\bvs\.?\b", re.IGNORECASE)
_SCORE_DASH_PATTERN = re.compile(
    r"\b(\d+)\s*[-–—]\s*(\d+)\b(?!\s*(?:point|pt|ponto))", re.IGNORECASE
)
_CLAUSE_DASH_PATTERN = re.compile(r"\s*[—–]\s*")
_SHARED_AUDIO_CACHE: OrderedDict[tuple[str, str], bytes] = OrderedDict()

_QUARTERS_BY_LOCALE: dict[str, tuple[str, str, str, str]] = {
    "en-US": ("first quarter", "second quarter", "third quarter", "fourth quarter"),
    "pt-BR": ("primeiro quarto", "segundo quarto", "terceiro quarto", "quarto quarto"),
}


class TtsSynthesisError(Exception):
    """Raised when neural commentary audio synthesis fails."""


class CommentaryTtsService:
    """Synthesize commentary text into MP3 audio using Microsoft Edge Neural TTS."""

    def __init__(
        self,
        *,
        communicate_factory: Callable[..., Any] = edge_tts.Communicate,
        cache: OrderedDict[tuple[str, str], bytes] | None = None,
        timeout_seconds: float = SYNTHESIS_TIMEOUT_SECONDS,
    ) -> None:
        """Initialize the TTS service with an optional audio cache and synthesizer factory.

        Args:
            communicate_factory: Callable constructing an edge-tts Communicate object.
            cache: Bounded LRU dictionary storing synthesized MP3 payloads.
            timeout_seconds: Maximum duration to wait for audio synthesis.
        """

        self._communicate_factory = communicate_factory
        self._cache = _SHARED_AUDIO_CACHE if cache is None else cache
        self._timeout_seconds = timeout_seconds

    @staticmethod
    def sanitize_text(text: str, locale: str = "en-US") -> str:
        """Normalize commentary text into natural spoken prose for speech synthesis.

        Args:
            text: Raw commentary string.
            locale: BCP-47 locale identifier controlling spoken expansions.

        Returns:
            Clean single-line spoken text bounded to MAX_TEXT_CHARS.
        """

        is_pt = locale.lower().startswith("pt")
        approx = "cerca de" if is_pt else "about"
        minutes = "minutos" if is_pt else "minutes"
        seconds = "segundos" if is_pt else "seconds"
        points = "pontos" if is_pt else "points"
        versus = "contra" if is_pt else "versus"
        score_joiner = "a" if is_pt else "to"
        quarters = _QUARTERS_BY_LOCALE["pt-BR" if is_pt else "en-US"]

        cleaned = _MARKDOWN_PATTERN.sub("", text)
        cleaned = _TILDE_NUM_PATTERN.sub(rf"{approx} \1", cleaned)
        cleaned = _APPROX_NUM_PATTERN.sub(rf"{approx} \1", cleaned)
        cleaned = cleaned.replace("~", "")
        cleaned = _MIN_ABBREV_PATTERN.sub(rf"\1 {minutes}", cleaned)
        cleaned = _SEC_ABBREV_PATTERN.sub(rf"\1 {seconds}", cleaned)
        cleaned = _PTS_ABBREV_PATTERN.sub(rf"\1 {points}", cleaned)
        cleaned = _THREE_PT_PATTERN.sub(
            "bola de três" if is_pt else "three-pointer", cleaned
        )
        cleaned = _TWO_PT_PATTERN.sub(
            "bola de dois" if is_pt else "two-pointer", cleaned
        )
        cleaned = _QUARTER_PATTERN.sub(
            lambda match: quarters[int(match.group(1)) - 1], cleaned
        )
        cleaned = _VS_PATTERN.sub(versus, cleaned)
        cleaned = _SCORE_DASH_PATTERN.sub(rf"\1 {score_joiner} \2", cleaned)
        cleaned = _CLAUSE_DASH_PATTERN.sub(", ", cleaned)
        cleaned = _WHITESPACE_PATTERN.sub(" ", cleaned).strip()
        if len(cleaned) <= MAX_TEXT_CHARS:
            return cleaned
        truncated = cleaned[:MAX_TEXT_CHARS]
        last_space = truncated.rfind(" ")
        return truncated[: last_space if last_space > 0 else MAX_TEXT_CHARS].strip()

    @staticmethod
    def resolve_voice(locale: str) -> str:
        """Select the neural announcer voice matching a locale.

        Args:
            locale: BCP-47 locale identifier such as en-US or pt-BR.

        Returns:
            Edge Neural TTS voice identifier.
        """

        return DEFAULT_VOICES_BY_LOCALE.get(locale, DEFAULT_VOICES_BY_LOCALE["en-US"])

    async def synthesize(self, text: str, locale: str = "en-US") -> bytes:
        """Synthesize commentary text into MP3 audio bytes with LRU caching.

        Args:
            text: Commentary line to narrate.
            locale: BCP-47 locale identifier selecting the narrator voice.

        Returns:
            Synthesized MP3 audio bytes.

        Raises:
            TtsSynthesisError: If input is empty or synthesis fails or times out.
        """

        sanitized = self.sanitize_text(text, locale)
        if not sanitized:
            raise TtsSynthesisError("Commentary text is empty after sanitization")

        voice = self.resolve_voice(locale)
        cache_key = (voice, sanitized)
        cached = self._cache.get(cache_key)
        if cached is not None:
            self._cache.move_to_end(cache_key)
            return cached

        audio_bytes = await self._generate_audio(sanitized, voice)
        self._store_cache(cache_key, audio_bytes)
        return audio_bytes

    async def _generate_audio(self, text: str, voice: str) -> bytes:
        """Stream MP3 audio chunks from Edge Neural TTS.

        Args:
            text: Sanitized commentary string.
            voice: Edge Neural TTS voice identifier.

        Returns:
            Complete MP3 byte payload.

        Raises:
            TtsSynthesisError: If synthesis times out, errors, or returns no audio.
        """

        async def _collect() -> bytes:
            communicator = self._communicate_factory(
                text,
                voice,
                rate=DEFAULT_RATE,
                pitch=DEFAULT_PITCH,
            )
            buffer = bytearray()
            async for chunk in communicator.stream():
                if chunk.get("type") == "audio":
                    data = chunk.get("data")
                    if isinstance(data, (bytes, bytearray)):
                        buffer.extend(data)
            return bytes(buffer)

        try:
            audio = await asyncio.wait_for(_collect(), timeout=self._timeout_seconds)
        except TimeoutError as exc:
            raise TtsSynthesisError("TTS synthesis timed out") from exc
        except Exception as exc:
            raise TtsSynthesisError(f"TTS synthesis failed: {exc}") from exc

        if not audio:
            raise TtsSynthesisError("TTS synthesis returned empty audio")
        return audio

    def _store_cache(self, key: tuple[str, str], audio: bytes) -> None:
        """Insert audio bytes into the bounded LRU cache.

        Args:
            key: Tuple of voice identifier and sanitized text.
            audio: Synthesized MP3 byte payload.
        """

        self._cache[key] = audio
        self._cache.move_to_end(key)
        while len(self._cache) > MAX_CACHE_ENTRIES:
            self._cache.popitem(last=False)
