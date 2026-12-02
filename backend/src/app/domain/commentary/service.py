"""Generate grounded basketball commentary through Pollinations."""

from __future__ import annotations

import asyncio
import http.client
import json
import logging
import re
import uuid
from typing import TYPE_CHECKING, Literal
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

if TYPE_CHECKING:
    from app.domain.matches.repository import MatchRepository

logger = logging.getLogger(__name__)

CommentaryLocale = Literal["en-US", "pt-BR"]
_ENDPOINT = "https://text.pollinations.ai/openai"
_MODEL = "openai"
_TIMEOUT_SECONDS = 20
_RECENT_EVENT_WINDOW_SIZE = 10
_RECENT_COMMENTARY_WINDOW_SIZE = 3
_DEFAULT_TEMPERATURE = 0.85
_DEFAULT_MAX_TOKENS = 900
_SYSTEM_PROMPT = (
    "Persona: You are an excited courtside basketball broadcaster writing one "
    "live play-by-play line that will be read aloud by TTS. Sound vivid, "
    "energetic, and natural. Write pure spoken prose: use no emoji, markdown, "
    "hashtags, symbols like ~, /, +, @, or shorthand like min, sec, pts, approx., "
    "3pt, 2pt, vs., or Q1-Q4. Always spell out natural spoken phrases such as "
    "'about five minutes left', 'third quarter', 'three-pointer', or '14 to 12'. "
    "Input: f/tf are current/total progress markers; ev contains the last 10 "
    "events (p is acting player, d is optional assist/victim detail); st "
    "contains cumulative stats (sc.h/sc.a are home/away scores and teams.h/teams.a "
    "give the real team names when provided); fx contains ranked facts, most "
    "important first; recent_commentary contains your last three lines. "
    "Rule 1: If fx is non-empty, the line must describe fx[0]. Use only fx[0] "
    "for its main angle. Mention a player's cumulative total only when fx[0] "
    "supports a scoring milestone. Repeat supplied numbers accurately. "
    "Rule 2: Never restate the newest event alone. A routine score, steal, or "
    "turnover is not the story. When fx is empty, describe a supported trend in "
    "ev or the score battle using real team names rather than just its last item. "
    "Rule 3: Avoid formulaic event recaps and canned constructions. Do not attach "
    "a player's cumulative total to their scoring event. "
    "Rule 4: At f >= 0.9*tf, use high-stakes language. Mention no clock unless "
    "tf-f <= 60. "
    "Rule 5: Do not share four consecutive words with recent_commentary and do "
    "not begin with the same two words as any of those lines. "
    "Rule 6: Write exactly one punchy sentence, at most 20 words, with no "
    "quotation marks or doubled punctuation. "
    "Prefer a team storyline — a run, a streak, a drought, a milestone — over the single latest event, whenever the facts include one. "
    "Never use the words 'frame' or 'frames'. Use minutes, quarters, or 'crunch time'. "
    "Vary sentence openings. Don't always start with the player's name. "
    "Few-shot guidance (exactly two pairs): "
    "BAD: Routine score recap with a player's ordinary total. "
    "GOOD: The home side has a 9-point unanswered run, shifting momentum. "
    "BAD: A lone turnover repeated without game context. "
    "GOOD: The visiting side has changed the lead three times in the last few minutes. "
    "Output only a valid JSON array with one object per input, each shaped exactly "
    'as {"f": frame_number, "c": "one sentence"}. Preserve every input f exactly '
    "and keep the same order. No extra keys, code fences, or text. Never invent "
    "players, events, numbers, or statistics. Use only evidence in the "
    "corresponding snapshot. Keep all commentary in the requested locale."
)
_LANGUAGE_INSTRUCTIONS: dict[CommentaryLocale, str] = {
    "en-US": "Write every commentary line in natural spoken English ready for voice narration.",
    "pt-BR": (
        "Escreva cada comentário em português brasileiro natural e fluente, pronto "
        "para narração em voz alta. Nunca use símbolos como ~ ou abreviações como "
        "min, pts ou Q1-Q4; escreva por extenso (por exemplo, 'cerca de 5 minutos', "
        "'terceiro quarto', 'bola de três'). Mantenha nomes próprios e números "
        "exatamente como foram fornecidos."
    ),
}
_BATCH_SIZE = 10


class CommentaryService:
    """Request short commentary completions from Pollinations with optional DB cache."""

    def __init__(self, match_repository: MatchRepository | None = None) -> None:
        """Initialize the service with an optional repository for caching.

        Args:
            match_repository: Repository used to read and persist cached lines.
        """

        self._match_repository = match_repository

    async def generate_or_load_batch(
        self,
        snapshots: list[dict[str, object]],
        recent_commentary: list[str] | None = None,
        locale: CommentaryLocale = "en-US",
        match_id: uuid.UUID | None = None,
    ) -> list[dict[str, object]]:
        """Return cached commentary for a match when available, else generate and cache.

        Args:
            snapshots: Ordered snapshots from a completed simulation.
            recent_commentary: Most recent lines sent before these snapshots.
            locale: Target commentary language.
            match_id: Optional match identifier enabling PostgreSQL caching.

        Returns:
            Frame-indexed commentary results matching the requested snapshots.
        """

        if match_id is not None and self._match_repository is not None:
            cached = await self._match_repository.get_cached_commentary(
                match_id, locale
            )
            if cached is not None:
                return cached

        generated = await self.generate_batch(snapshots, recent_commentary, locale)

        if match_id is not None and self._match_repository is not None:
            await self._match_repository.save_cached_commentary(
                match_id, locale, generated
            )
        return generated

    async def generate_batch(
        self,
        snapshots: list[dict[str, object]],
        recent_commentary: list[str] | None = None,
        locale: CommentaryLocale = "en-US",
    ) -> list[dict[str, object]]:
        """Generate commentary for snapshots in groups of ten.

        Args:
            snapshots: Ordered snapshots from a completed simulation.
            recent_commentary: Most recent lines sent before these snapshots.

        Returns:
            One frame-indexed result for each input snapshot.
        """

        if not snapshots:
            return []

        groups = [
            snapshots[index : index + _BATCH_SIZE]
            for index in range(0, len(snapshots), _BATCH_SIZE)
        ]
        recent = list((recent_commentary or [])[-_RECENT_COMMENTARY_WINDOW_SIZE:])
        generated_groups: list[list[dict[str, object]]] = []
        for group in groups:
            try:
                generated = await asyncio.to_thread(
                    self._generate_batch_sync,
                    group,
                    recent.copy(),
                    locale,
                )
            except (
                HTTPError,
                URLError,
                TimeoutError,
                OSError,
                http.client.HTTPException,
                json.JSONDecodeError,
                KeyError,
                IndexError,
                TypeError,
                UnicodeDecodeError,
            ) as error:
                logger.warning(
                    "Commentary batch request failed (%s).",
                    type(error).__name__,
                )
                generated = [
                    {
                        "f": snapshot["f"],
                        "c": None,
                    }
                    for snapshot in group
                ]
            generated_groups.append(generated)
            recent.extend(
                result["c"] for result in generated if isinstance(result.get("c"), str)
            )
            recent = recent[-_RECENT_COMMENTARY_WINDOW_SIZE:]

        generated_by_frame = {
            result["f"]: result["c"] for group in generated_groups for result in group
        }
        return [
            {"f": snapshot["f"], "c": generated_by_frame.get(snapshot["f"])}
            for snapshot in snapshots
        ]

    @staticmethod
    def _generate_batch_sync(
        snapshots: list[dict[str, object]],
        recent_commentary: list[str] | None = None,
        locale: CommentaryLocale = "en-US",
    ) -> list[dict[str, object]]:
        """Generate and validate commentary for one batch of up to ten frames.

        Args:
            snapshots: Snapshots sent together in one provider request.

        Returns:
            Frame-indexed generated commentary, with ``None`` for invalid items.
        """

        snapshots = [
            {
                **snapshot,
                "ev": snapshot.get("ev", [])[-_RECENT_EVENT_WINDOW_SIZE:],
            }
            for snapshot in snapshots
        ]
        generated = CommentaryService._request_batch_sync(
            snapshots,
            recent_commentary or [],
            locale,
            temperature=_DEFAULT_TEMPERATURE,
            max_tokens=_DEFAULT_MAX_TOKENS,
        )
        inputs_by_frame = {snapshot["f"]: snapshot for snapshot in snapshots}
        generated_by_frame: dict[int, str] = {}
        for item in generated:
            if not isinstance(item, dict):
                continue
            frame = item.get("f")
            text = item.get("c")
            if (
                not isinstance(frame, int)
                or frame not in inputs_by_frame
                or frame in generated_by_frame
                or not isinstance(text, str)
            ):
                continue
            generated_by_frame[frame] = text

        results_by_frame: dict[int, str | None] = {}
        for snapshot in snapshots:
            frame = snapshot["f"]
            results_by_frame[frame] = _normalize_commentary(
                generated_by_frame.get(frame, ""),
                locale,
            )

        return [
            {"f": snapshot["f"], "c": results_by_frame[snapshot["f"]]}
            for snapshot in snapshots
        ]

    @staticmethod
    def _request_batch_sync(
        snapshots: list[dict[str, object]],
        recent_commentary: list[str],
        locale: CommentaryLocale,
        *,
        temperature: float,
        max_tokens: int,
    ) -> list[object]:
        payload = {
            "model": _MODEL,
            "temperature": temperature,
            "messages": [
                {
                    "role": "system",
                    "content": f"{_SYSTEM_PROMPT}\n{_LANGUAGE_INSTRUCTIONS[locale]}",
                },
                {
                    "role": "user",
                    "content": json.dumps(
                        {
                            "locale": locale,
                            "recent_commentary": recent_commentary[
                                -_RECENT_COMMENTARY_WINDOW_SIZE:
                            ],
                            "snapshots": snapshots,
                        },
                        separators=(",", ":"),
                    ),
                },
            ],
            "max_tokens": max_tokens,
        }
        request = Request(
            _ENDPOINT,
            data=json.dumps(payload, separators=(",", ":")).encode("utf-8"),
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(request, timeout=_TIMEOUT_SECONDS) as response:
            if response.status != 200:
                raise URLError(f"HTTP {response.status}")
            completion = json.loads(response.read())

        try:
            content = completion["choices"][0]["message"]["content"]
            generated = _parse_json_array(content)
        except (KeyError, IndexError, TypeError, json.JSONDecodeError):
            logger.warning("Commentary provider returned an invalid batch.")
            return []

        if not isinstance(generated, list):
            logger.warning("Commentary provider returned an invalid batch.")
            return []
        return generated


def _parse_json_array(content: object) -> object:
    """Parse a JSON array from LLM output, stripping optional markdown fences."""
    if not isinstance(content, str):
        raise TypeError("Expected string content")
    cleaned = content.strip()
    fence_match = re.search(r"```(?:json)?\s*([\s\S]*?)```", cleaned, re.IGNORECASE)
    if fence_match:
        cleaned = fence_match.group(1).strip()
    try:
        return json.loads(cleaned)
    except json.JSONDecodeError:
        start = cleaned.find("[")
        end = cleaned.rfind("]")
        if start != -1 and end > start:
            return json.loads(cleaned[start : end + 1])
        raise


def _normalize_commentary(
    content: str, locale: CommentaryLocale = "en-US"
) -> str | None:
    normalized = " ".join(content.split())
    if not normalized:
        return None
    if (
        re.search(r"\bframes?\b", normalized, flags=re.IGNORECASE)
        or re.search(r"\bsimulation\b", normalized, flags=re.IGNORECASE)
        or re.search(r"\d+/\d+", normalized, flags=re.IGNORECASE)
    ):
        return None
    approx_word = "cerca de" if locale == "pt-BR" else "about"
    min_word = "minutos" if locale == "pt-BR" else "minutes"
    sec_word = "segundos" if locale == "pt-BR" else "seconds"
    pts_word = "pontos" if locale == "pt-BR" else "points"
    normalized = re.sub(r"~\s*(\d+)", rf"{approx_word} \1", normalized)
    normalized = re.sub(
        r"\bapprox\.?\s*(\d+)", rf"{approx_word} \1", normalized, flags=re.IGNORECASE
    )
    normalized = normalized.replace("~", "")
    normalized = re.sub(
        r"\b(\d+)\s*mins?\.?\b", rf"\1 {min_word}", normalized, flags=re.IGNORECASE
    )
    normalized = re.sub(
        r"\b(\d+)\s*secs?\.?\b", rf"\1 {sec_word}", normalized, flags=re.IGNORECASE
    )
    normalized = re.sub(
        r"\b(\d+)\s*pts\.?\b", rf"\1 {pts_word}", normalized, flags=re.IGNORECASE
    )
    normalized = " ".join(normalized.split()).strip()
    return normalized or None
