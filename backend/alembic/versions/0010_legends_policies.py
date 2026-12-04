"""Persist per-side Legends policies on match simulations.

Revision ID: 0010_legends_policies
Revises: 0009_commentary_cache
Create Date: 2026-12-04 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0010_legends_policies"
down_revision: str | Sequence[str] | None = "0009_commentary_cache"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "match_simulations",
        sa.Column("legends_policies", sa.JSON(), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("match_simulations", "legends_policies")
