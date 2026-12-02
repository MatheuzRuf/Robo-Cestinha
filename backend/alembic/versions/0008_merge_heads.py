"""Merge legends policy and session names migration heads.

Revision ID: 0008_merge_heads
Revises: 0006_legends_policy, 0007_session_names
Create Date: 2026-12-01 00:00:00.000000

"""

from collections.abc import Sequence

revision: str = "0008_merge_heads"
down_revision: str | Sequence[str] | None = (
    "0006_legends_policy",
    "0007_session_names",
)
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    pass


def downgrade() -> None:
    pass
