"""Persist cached match commentary by locale on match simulations.

Revision ID: 0009_commentary_cache
Revises: 0008_merge_heads
Create Date: 2026-12-01 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0009_commentary_cache"
down_revision: str | Sequence[str] | None = "0008_merge_heads"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "match_simulations",
        sa.Column("commentaries", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("match_simulations", "commentaries")
