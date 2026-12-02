import asyncio
import json
from unittest.mock import patch
from urllib.error import URLError

from app.domain.commentary.service import (
    CommentaryService,
    _normalize_commentary,
)


def _snapshot():
    return {
        "f": 30,
        "tf": 1000,
        "ev": [{"f": 30, "ty": "Score", "p": "Jordan", "tm": "HOME", "pts": 2}],
        "st": {
            "sc": {"h": 24, "a": 20},
            "tf": {"HOME": 2, "AWAY": 1},
            "pp": {"Jordan": 8},
        },
    }


def test_post_filter_rejects_only_the_three_requested_patterns():
    for text in (
        "The teams trade baskets across the final frames.",
        "The simulation opens with a sharp defensive stand.",
        "A three-point run in 9/10 possessions changes the pace.",
    ):
        assert _normalize_commentary(text) is None

    for text in (
        "Q4 brings a close finish.",
        "The team owns the run, with momentum on its side.",
        "The crowd is ready 🔥!",
    ):
        assert _normalize_commentary(text) == text


def test_post_filter_accepts_ten_fresh_commentary_lines():
    lines = [
        "The home side is finding its rhythm tonight.",
        "Jordan controls the tempo with a sharp finish.",
        "The defense keeps closing every lane.",
        "A late rally brings the crowd to its feet.",
        "The visitors answer with confident ball movement.",
        "The contest stays tight through the quarter.",
        "The bench brings fresh energy to the floor.",
        "A patient possession opens the paint.",
        "The lead changes hands as both teams press.",
        "The final stretch promises a dramatic finish.",
    ]

    rejected = [line for line in lines if _normalize_commentary(line) is None]

    assert rejected == []
    assert len(rejected) / len(lines) < 0.2


def test_generate_batch_requests_ten_snapshots_in_one_provider_call():
    snapshots = [
        {
            **_snapshot(),
            "f": frame,
            "ev": [{"f": frame, "ty": "Score", "p": "Jordan", "tm": "HOME", "pts": 2}],
        }
        for frame in range(10, 20)
    ]
    lines = [
        "Jordan powers through contact!",
        "Jordan controls the tempo!",
        "Jordan finds a clean lane!",
        "Jordan keeps the offense moving!",
        "Jordan changes the pace!",
        "Jordan creates space on the wing!",
        "Jordan drives the defense backward!",
        "Jordan sets up another attack!",
        "Jordan keeps pressure on the defense!",
        "Jordan guides the possession forward!",
    ]
    response_body = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        [
                            {"f": snapshot["f"], "c": lines[index]}
                            for index, snapshot in enumerate(snapshots)
                        ]
                    )
                }
            }
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(
            CommentaryService().generate_batch(
                snapshots, ["Jordan opened the scoring on the prior possession!"]
            )
        )

    assert results == [
        {"f": frame, "c": lines[index]} for index, frame in enumerate(range(10, 20))
    ]
    response.assert_called_once()
    request = response.call_args.args[0]
    body = json.loads(request.data)
    content = json.loads(body["messages"][1]["content"])
    assert len(content["snapshots"]) == 10
    assert content["recent_commentary"] == [
        "Jordan opened the scoring on the prior possession!"
    ]
    prompt = body["messages"][0]["content"]
    assert "the line must describe fx[0]" in prompt
    assert "Never restate the newest event alone" in prompt
    assert "at most 20 words" in prompt
    assert (
        "Prefer a team storyline — a run, a streak, a drought, a milestone — over the single latest event, whenever the facts include one."
        in prompt
    )
    assert (
        "Never use the words 'frame' or 'frames'. Use minutes, quarters, or 'crunch time'."
        in prompt
    )
    assert (
        "Vary sentence openings. Don't always start with the player's name." in prompt
    )
    assert prompt.count("BAD:") == 2
    assert prompt.count("GOOD:") == 2
    for phrase in (
        "now at",
        "buries a",
        "coughs it up",
        "what a swing",
        "jumps the passing lane",
    ):
        assert phrase not in prompt.casefold()
    assert content["locale"] == "en-US"
    assert body["max_tokens"] == 900
    assert body["temperature"] == 0.85


def test_generate_batch_requests_brazilian_portuguese_commentary():
    snapshot = _snapshot()
    response_body = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        [
                            {
                                "f": snapshot["f"],
                                "c": "Jordan converte mais uma cesta importante!",
                            }
                        ]
                    )
                }
            }
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(
            CommentaryService().generate_batch([snapshot], locale="pt-BR")
        )

    request = response.call_args.args[0]
    body = json.loads(request.data)
    content = json.loads(body["messages"][1]["content"])
    assert results == [
        {"f": snapshot["f"], "c": "Jordan converte mais uma cesta importante!"}
    ]
    assert content["locale"] == "pt-BR"
    assert "português brasileiro natural e fluente" in body["messages"][0]["content"]


def test_generate_batch_returns_null_when_provider_fails():
    with patch(
        "app.domain.commentary.service.urlopen",
        side_effect=URLError("provider unavailable"),
    ):
        results = asyncio.run(
            CommentaryService().generate_batch([_snapshot()], locale="pt-BR")
        )

    assert results == [{"f": 30, "c": None}]


def test_generate_batch_skips_banned_score_template():
    snapshot = _snapshot()
    response_body = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        [{"f": snapshot["f"], "c": "Jayson Tatum buries a 2—now at 2!"}]
                    )
                }
            }
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [{"f": 30, "c": "Jayson Tatum buries a 2—now at 2!"}]


def test_generate_batch_accepts_commentary_that_does_not_echo_the_top_fact():
    snapshot = {
        **_snapshot(),
        "fx": [{"k": "run", "t": "Warriors on a 9-point run"}],
    }
    response_body = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        [{"f": snapshot["f"], "c": "Jordan scores again!"}]
                    )
                }
            }
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [{"f": 30, "c": "Jordan scores again!"}]


def test_generate_batch_does_not_replace_provider_failure_with_a_fact():
    snapshot = {
        **_snapshot(),
        "fx": [{"k": "run", "t": "Warriors on a 9-point run"}],
    }

    with patch(
        "app.domain.commentary.service.urlopen",
        side_effect=URLError("provider unavailable"),
    ):
        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [{"f": 30, "c": None}]


def test_generate_batch_returns_null_for_unavailable_portuguese_generation():
    snapshot = {
        **_snapshot(),
        "fx": [{"k": "run", "t": "Warriors on a 9-point run"}],
    }

    with patch(
        "app.domain.commentary.service.urlopen",
        side_effect=URLError("provider unavailable"),
    ):
        results = asyncio.run(
            CommentaryService().generate_batch([snapshot], locale="pt-BR")
        )

    assert results == [{"f": 30, "c": None}]


def test_generate_batch_does_not_retry_or_drop_near_duplicates():
    snapshot = _snapshot()
    response_body = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        [{"f": 30, "c": "Jordan controls the tempo tonight!"}]
                    )
                }
            }
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(
            CommentaryService().generate_batch(
                [snapshot], ["Jordan controls the tempo tonight!"]
            )
        )

    assert results == [{"f": 30, "c": "Jordan controls the tempo tonight!"}]
    response.assert_called_once()


def test_generate_batch_accepts_single_word_and_unverified_player_lines():
    snapshot = _snapshot()
    response_body = {
        "choices": [{"message": {"content": json.dumps([{"f": 30, "c": "Perfect!"}])}}]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [{"f": 30, "c": "Perfect!"}]


def test_generate_batch_accepts_wrong_player_attribution_without_a_filter():
    snapshot = _snapshot()
    snapshot["ev"].insert(
        0, {"f": 20, "ty": "Score", "p": "Casey", "tm": "AWAY", "pts": 2}
    )
    snapshot["st"]["pp"]["Casey"] = 10
    response_body = {
        "choices": [
            {
                "message": {
                    "content": json.dumps(
                        [{"f": snapshot["f"], "c": "Casey scores again!"}]
                    )
                }
            }
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [{"f": 30, "c": "Casey scores again!"}]


def test_generate_batch_accepts_banned_wording_and_keeps_missing_items_null():
    snapshots = [
        {
            **_snapshot(),
            "f": 42,
            "ev": [{"f": 42, "ty": "Steal", "p": "Jordan", "tm": "HOME"}],
        },
        {
            **_snapshot(),
            "f": 43,
            "ev": [{"f": 43, "ty": "Block", "p": "Casey", "tm": "AWAY"}],
        },
    ]

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(
            {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                [{"f": 42, "c": "Jordan jumps the passing lane!"}]
                            )
                        }
                    }
                ]
            }
        ).encode()

        results = asyncio.run(CommentaryService().generate_batch(snapshots))

    assert results == [
        {"f": 42, "c": "Jordan jumps the passing lane!"},
        {"f": 43, "c": None},
    ]


def test_generate_batch_skips_only_the_three_post_filter_patterns():
    snapshot = _snapshot()
    output = "The game finishes with 2/3 momentum swings."
    response_body = {
        "choices": [
            {"message": {"content": json.dumps([{"f": snapshot["f"], "c": output}])}}
        ]
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [{"f": 30, "c": None}]


def test_generate_batch_limits_each_snapshot_to_ten_recent_events():
    snapshot = {
        **_snapshot(),
        "f": 50,
        "ev": [
            {"f": frame, "ty": "Pass", "p": "Jordan", "tm": "HOME"}
            for frame in range(1, 51)
        ],
    }

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(
            {
                "choices": [
                    {
                        "message": {
                            "content": json.dumps(
                                [{"f": snapshot["f"], "c": "What a wild run!"}]
                            )
                        }
                    }
                ]
            }
        ).encode()

        CommentaryService()._generate_batch_sync([snapshot])

    request = response.call_args.args[0]
    sent_content = json.loads(json.loads(request.data)["messages"][1]["content"])
    sent_snapshot = sent_content["snapshots"][0]
    assert len(sent_snapshot["ev"]) == 10
    assert sent_snapshot["ev"][0]["f"] == 41
    assert sent_snapshot["ev"][-1]["f"] == 50
    assert len(snapshot["ev"]) == 50


def test_generate_batch_passes_recent_generated_commentary_to_next_group():
    snapshots = [
        {
            **_snapshot(),
            "f": frame,
            "ev": [{"f": frame, "ty": "Score", "p": "Jordan", "tm": "HOME", "pts": 2}],
        }
        for frame in range(1, 13)
    ]
    initial_history = ["Jordan opened the scoring with a strong drive!"]
    first_group = [
        {"f": frame, "c": f"Jordan scores at frame {frame}!"} for frame in range(1, 11)
    ]
    second_group = [
        {"f": frame, "c": f"Jordan scores at frame {frame}!"} for frame in range(11, 13)
    ]

    with patch.object(
        CommentaryService,
        "_generate_batch_sync",
        side_effect=[first_group, second_group],
    ) as generate_sync:
        asyncio.run(CommentaryService().generate_batch(snapshots, initial_history))

    assert generate_sync.call_args_list[0].args[1] == initial_history
    assert generate_sync.call_args_list[1].args[1] == [
        f"Jordan scores at frame {frame}!" for frame in range(8, 11)
    ]


def test_generate_batch_leaves_provider_failures_for_frontend_fallbacks():
    snapshots = [
        {
            **_snapshot(),
            "f": 42,
            "ev": [
                {"f": 30, "ty": "Pass", "p": "Jordan", "tm": "HOME"},
                {"f": 42, "ty": "Score", "p": "Jordan", "tm": "HOME", "pts": 3},
            ],
        }
    ]

    with patch.object(
        CommentaryService,
        "_generate_batch_sync",
        side_effect=TimeoutError("provider unavailable"),
    ):
        results = asyncio.run(CommentaryService().generate_batch(snapshots))

    assert results == [{"f": 42, "c": None}]


def test_generate_batch_splits_more_than_ten_snapshots():
    snapshots = [
        {
            **_snapshot(),
            "f": frame,
            "ev": [{"f": frame, "ty": "Score", "p": "Jordan", "tm": "HOME", "pts": 2}],
        }
        for frame in range(1, 13)
    ]

    with patch.object(
        CommentaryService,
        "_generate_batch_sync",
        side_effect=[
            [{"f": frame, "c": f"Frame {frame} scores!"} for frame in range(1, 11)],
            [{"f": frame, "c": f"Frame {frame} scores!"} for frame in range(11, 13)],
        ],
    ) as generate_sync:
        results = asyncio.run(CommentaryService().generate_batch(snapshots))

    assert [result["f"] for result in results] == list(range(1, 13))
    assert generate_sync.call_count == 2
    assert [len(call.args[0]) for call in generate_sync.call_args_list] == [10, 2]


def test_generate_batch_parses_markdown_fenced_json():
    snapshot = _snapshot()
    fenced = '```json\n[{"f": 30, "c": "Lakers stretch the lead with crisp ball movement!"}]\n```'
    response_body = {"choices": [{"message": {"content": fenced}}]}

    with patch("app.domain.commentary.service.urlopen") as response:
        mock_response = response.return_value.__enter__.return_value
        mock_response.status = 200
        mock_response.read.return_value = json.dumps(response_body).encode()

        results = asyncio.run(CommentaryService().generate_batch([snapshot]))

    assert results == [
        {"f": 30, "c": "Lakers stretch the lead with crisp ball movement!"}
    ]


def test_generate_or_load_batch_returns_cached_without_calling_provider():
    import uuid

    match_id = uuid.uuid4()
    cached_lines = [{"f": 30, "c": "Cached broadcast call!"}]

    class FakeMatchRepository:
        def __init__(self):
            self.saved = []

        async def get_cached_commentary(self, mid, locale):
            assert mid == match_id
            assert locale == "en-US"
            return cached_lines

        async def save_cached_commentary(self, mid, locale, entries):
            self.saved.append((mid, locale, entries))

    repo = FakeMatchRepository()
    with patch("app.domain.commentary.service.urlopen") as mock_urlopen:
        results = asyncio.run(
            CommentaryService(match_repository=repo).generate_or_load_batch(
                [_snapshot()], [], "en-US", match_id=match_id
            )
        )

    assert results == cached_lines
    mock_urlopen.assert_not_called()
    assert repo.saved == []


def test_generate_or_load_batch_caches_generated_lines_on_miss():
    import uuid

    match_id = uuid.uuid4()
    generated = [{"f": 30, "c": "Freshly generated call!"}]

    class FakeMatchRepository:
        def __init__(self):
            self.saved = []

        async def get_cached_commentary(self, mid, locale):
            return None

        async def save_cached_commentary(self, mid, locale, entries):
            self.saved.append((mid, locale, entries))

    repo = FakeMatchRepository()
    with patch.object(
        CommentaryService,
        "generate_batch",
        return_value=generated,
    ):
        results = asyncio.run(
            CommentaryService(match_repository=repo).generate_or_load_batch(
                [_snapshot()], [], "pt-BR", match_id=match_id
            )
        )

    assert results == generated
    assert repo.saved == [(match_id, "pt-BR", generated)]
