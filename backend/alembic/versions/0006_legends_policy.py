"""Persist the simulation policy configuration.

Revision ID: 0006_legends_policy
Revises: 0005_nba_media_ids
Create Date: 2026-11-14 00:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0006_legends_policy"
down_revision: str | Sequence[str] | None = "0005_nba_media_ids"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "match_simulations",
        sa.Column("legends_sides", sa.JSON(), nullable=True),
    )
    op.add_column(
        "match_simulations", sa.Column("policy_version", sa.String(), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("match_simulations", "policy_version")
    op.drop_column("match_simulations", "legends_sides")
