from dataclasses import dataclass
from pathlib import Path

from app.core.secrets import secrets

_DEFAULT_MAX_SIMULATION_ITERATIONS = 1000
_DEFAULT_LEGENDS_MODEL_PATH = (
    Path(__file__).resolve().parents[3] / "models" / "legends-ppo.zip"
)


@dataclass(frozen=True)
class Settings:
    """Application settings loaded from secrets."""

    database_url: str
    api_cors_origins: list[str]
    max_simulation_iterations: int
    legends_model_path: str | None


def load_settings() -> Settings:
    """Load runtime settings from the configured secret source."""

    return Settings(
        database_url=secrets.get("DATABASE_URL"),
        api_cors_origins=secrets.get("API_CORS_ORIGINS", "http://localhost:5173").split(
            ","
        ),
        max_simulation_iterations=int(
            secrets.get(
                "MAX_SIMULATION_ITERATIONS",
                _DEFAULT_MAX_SIMULATION_ITERATIONS,
            )
        ),
        legends_model_path=secrets.get(
            "LEGENDS_MODEL_PATH", str(_DEFAULT_LEGENDS_MODEL_PATH)
        )
        or str(_DEFAULT_LEGENDS_MODEL_PATH),
    )


settings = load_settings()
