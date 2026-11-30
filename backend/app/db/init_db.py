"""Initialize database tables in Neon PostgreSQL."""

from app.db.models import Base
from app.db.session import engine


def init_db() -> None:
    """Create tables if they do not already exist."""
    Base.metadata.create_all(bind=engine)
