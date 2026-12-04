"""Initialize database tables in Neon PostgreSQL."""

from sqlalchemy import inspect, text

from app.db.models import Base
from app.db.session import engine


def init_db() -> None:
    """Create tables if they do not already exist and add missing optional columns."""
    Base.metadata.create_all(bind=engine)
    try:
        inspector = inspect(engine)
        if "finops_policies" in inspector.get_table_names():
            cols = {c["name"] for c in inspector.get_columns("finops_policies")}
            with engine.begin() as conn:
                if "ai_review_json" not in cols:
                    conn.execute(text("ALTER TABLE finops_policies ADD COLUMN ai_review_json TEXT"))
                if "fixed_rules_json" not in cols:
                    conn.execute(text("ALTER TABLE finops_policies ADD COLUMN fixed_rules_json TEXT"))
                if "greenops_enabled" not in cols:
                    conn.execute(text("ALTER TABLE finops_policies ADD COLUMN greenops_enabled INTEGER NOT NULL DEFAULT 0"))
                if "greenops_region" not in cols:
                    conn.execute(text("ALTER TABLE finops_policies ADD COLUMN greenops_region VARCHAR(64) NOT NULL DEFAULT ''"))
    except Exception:
        pass
