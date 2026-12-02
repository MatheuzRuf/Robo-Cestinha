from typing import Annotated

from fastapi import Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.db.base import get_db
from app.domain.bracket.repository import BracketRepository
from app.domain.bracket.service import BracketService
from app.domain.commentary.service import CommentaryService
from app.domain.commentary.tts_service import CommentaryTtsService
from app.domain.matches.engine_adapter import MatchEngineAdapter
from app.domain.matches.repository import MatchRepository
from app.domain.matches.service import MatchService
from app.domain.sessions.repository import SessionRepository
from app.domain.sessions.service import SessionService
from app.domain.sessions.setup_service import SessionSetupService
from app.domain.teams.repository import TeamRepository
from app.domain.teams.service import TeamLockerService


class ServiceFactory:
    """Build request-scoped application services."""

    def __init__(self, db: Annotated[AsyncSession, Depends(get_db)]) -> None:
        """Initialize the factory with a request-scoped database session.

        Args:
            db: Active async database session.
        """

        self._db = db

    def bracket_service(self) -> BracketService:
        """Build a bracket service for the current request.

        Returns:
            A bracket service backed by the current database session.
        """

        return BracketService(
            repository=BracketRepository(self._db),
            session_service=self.session_service(),
        )

    def session_service(self) -> SessionService:
        """Build a session service for the current request.

        Returns:
            A session service backed by the current database session.
        """

        return SessionService(
            repository=SessionRepository(self._db),
        )

    def session_setup_service(self) -> SessionSetupService:
        """Build a session creation workflow with its initial bracket.

        Returns:
            A setup service backed by the current database session.
        """

        session_service = self.session_service()
        bracket_service = BracketService(
            repository=BracketRepository(self._db),
            session_service=session_service,
        )
        return SessionSetupService(session_service, bracket_service)

    def match_service(self) -> MatchService:
        """Build a match service for the current request.

        Returns:
            A match service backed by the current database session.
        """

        return MatchService(
            repository=MatchRepository(self._db),
            engine_adapter=MatchEngineAdapter(
                legends_model_path=settings.legends_model_path
            ),
            max_iterations=settings.max_simulation_iterations,
        )

    def team_locker_service(self) -> TeamLockerService:
        """Build a team locker service for the current request.

        Returns:
            A team locker service backed by the current database session.
        """

        return TeamLockerService(
            repository=TeamRepository(self._db),
            session_service=self.session_service(),
        )

    def commentary_service(self) -> CommentaryService:
        """Build a commentary service with database caching support.

        Returns:
            A commentary service backed by the current database session.
        """

        return CommentaryService(match_repository=MatchRepository(self._db))

    def commentary_tts_service(self) -> CommentaryTtsService:
        """Build a neural TTS synthesis service for commentary narration.

        Returns:
            A neural commentary TTS service.
        """

        return CommentaryTtsService()
