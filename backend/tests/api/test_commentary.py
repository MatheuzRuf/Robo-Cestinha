from app.api.main import app
from app.domain.commentary.service import CommentaryService
from fastapi.testclient import TestClient


def test_commentary_route_rejects_more_than_forty_events():
    payload = {
        "snapshots": [
            {
                "f": 30,
                "tf": 1000,
                "ev": [{"f": frame, "ty": "Score"} for frame in range(41)],
                "st": {"sc": {"h": 0, "a": 0}, "tf": {}, "pp": {}},
            }
        ],
    }

    with TestClient(app) as client:
        response = client.post("/commentary/batch", json=payload)

    assert response.status_code == 422


def test_commentary_batch_route_accepts_forty_event_window(monkeypatch):
    async def generate_batch(self, snapshots, recent_commentary, locale):
        assert len(snapshots[0]["ev"]) == 40
        assert recent_commentary == []
        assert locale == "en-US"
        return [{"f": snapshots[0]["f"], "c": "What a wild run!"}]

    monkeypatch.setattr(CommentaryService, "generate_batch", generate_batch)
    payload = {
        "snapshots": [
            {
                "f": 30,
                "tf": 1000,
                "ev": [{"f": frame, "ty": "Pass"} for frame in range(40)],
                "st": {"sc": {"h": 0, "a": 0}, "tf": {}, "pp": {}},
            }
        ],
    }

    with TestClient(app) as client:
        response = client.post("/commentary/batch", json=payload)

    assert response.status_code == 200


def test_commentary_batch_route_preserves_frame_associations(monkeypatch):
    async def generate_batch(self, snapshots, recent_commentary, locale):
        assert [snapshot["f"] for snapshot in snapshots] == [10, 20]
        assert recent_commentary == ["Jordan scored on the prior possession!"]
        assert locale == "pt-BR"
        assert snapshots[0]["phase"] == "Q1"
        assert snapshots[0]["left"] == "~48 min left"
        assert snapshots[0]["fx"] == [{"k": "milestone", "t": "Jordan just hit 20"}]
        return [{"f": 10, "c": "Jordan scores!"}, {"f": 20, "c": None}]

    monkeypatch.setattr(CommentaryService, "generate_batch", generate_batch)
    payload = {
        "snapshots": [
            {
                "f": frame,
                "tf": 1000,
                "phase": "Q1",
                "left": "~48 min left",
                "ev": [
                    {"f": frame, "ty": "Score", "p": "Jordan", "tm": "HOME", "pts": 2}
                ],
                "st": {"sc": {"h": frame, "a": 0}, "tf": {}, "pp": {"Jordan": frame}},
                **(
                    {"fx": [{"k": "milestone", "t": "Jordan just hit 20"}]}
                    if frame == 10
                    else {}
                ),
            }
            for frame in (10, 20)
        ],
        "recent_commentary": ["Jordan scored on the prior possession!"],
        "locale": "pt-BR",
    }

    with TestClient(app) as client:
        response = client.post("/commentary/batch", json=payload)

    assert response.status_code == 200
    assert response.json() == {
        "commentaries": [{"f": 10, "c": "Jordan scores!"}, {"f": 20, "c": None}]
    }


def test_commentary_batch_route_rejects_more_than_three_recent_lines():
    payload = {
        "snapshots": [
            {
                "f": 10,
                "tf": 100,
                "ev": [],
                "st": {"sc": {"h": 0, "a": 0}, "tf": {}, "pp": {}},
            }
        ],
        "recent_commentary": ["line one", "line two", "line three", "line four"],
    }

    with TestClient(app) as client:
        response = client.post("/commentary/batch", json=payload)

    assert response.status_code == 422
