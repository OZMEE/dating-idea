import pytest
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import Session, sessionmaker
from sqlalchemy.pool import StaticPool

from app.db.session import get_db
from app.main import app
from app.models.auth import UserORM
from app.models.base import Base
from app.models.option import OptionORM
from app.models.participant import RoomParticipantORM
from app.models.room import RoomORM
from typing import Generator

TEST_DATABASE_URL = "sqlite:///:memory:"

test_engine = engine = create_engine(
        TEST_DATABASE_URL,
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )

TestSessionLocal = sessionmaker(bind=test_engine,
                                autocommit=False,
                                autoflush=False,)

def override_get_db() -> Generator[Session, None, None]:
    """Зависимость FastAPI для тестовой БД."""
    db = TestSessionLocal()
    try:
        yield db
    finally:
        db.close()

app.dependency_overrides[get_db] = override_get_db

@pytest.fixture(autouse=True)
def setup_db():
    Base.metadata.create_all(bind=test_engine)
    yield
    Base.metadata.drop_all(bind=test_engine)

@pytest.fixture()
def db_session() -> Generator[Session, None, None]:
    """Pytest-фикстура с сессией БД."""
    db = TestSessionLocal()
    try:
        yield db
    finally:
        db.close()

@pytest.fixture()
def client():
    return TestClient(app)


@pytest.fixture()
def dev_user(db_session: Session) -> UserORM:
    user = UserORM(
        email="dev_user@example.com",
        username="dev_user",
        name="dev_user",
        password_hash="dev_hash",
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture()
def open_room(db_session: Session, dev_user: UserORM) -> RoomORM:
    room = RoomORM(
        owner_id=dev_user.id,
        title="Тестовая комната",
        status="open",
        limit_participants=5,
        invite_code="OPEN1234",
    )
    db_session.add(room)
    db_session.flush()

    participant = RoomParticipantORM(user_id=dev_user.id, room_id=room.id)
    db_session.add(participant)
    db_session.commit()
    db_session.refresh(room)
    return room


@pytest.fixture()
def closed_room(db_session: Session, dev_user: UserORM) -> RoomORM:
    room = RoomORM(
        owner_id=dev_user.id,
        title="Закрытая комната",
        status="closed",
        limit_participants=5,
        invite_code="CLOS1234",
    )
    db_session.add(room)
    db_session.flush()

    participant = RoomParticipantORM(user_id=dev_user.id, room_id=room.id)
    db_session.add(participant)
    db_session.commit()
    db_session.refresh(room)
    return room


@pytest.fixture()
def second_user(db_session: Session) -> UserORM:
    user = UserORM(
        email="partner@example.com",
        username="partner",
        name="Partner",
        password_hash="hash_partner",
    )
    db_session.add(user)
    db_session.commit()
    db_session.refresh(user)
    return user


@pytest.fixture()
def sample_option(db_session: Session, open_room: RoomORM, dev_user: UserORM) -> OptionORM:
    participant = (
        db_session.query(RoomParticipantORM)
        .filter(
            RoomParticipantORM.room_id == open_room.id,
            RoomParticipantORM.user_id == dev_user.id,
        )
        .first()
    )
    option = OptionORM(
        room_id=open_room.id,
        participant_owner_id=participant.id,
        title="Пойти в кино",
        description="Вечерний сеанс",
    )
    db_session.add(option)
    db_session.commit()
    db_session.refresh(option)
    return option

@pytest.fixture()
def expired_room(db_session: Session, dev_user: UserORM) -> RoomORM:
    room = RoomORM(
        owner_id=dev_user.id,
        title="Комната с истёкшим дедлайном",
        status="open",
        limit_participants=5,
        deadline=datetime.now(timezone.utc) - timedelta(hours=1),
        invite_code="EXP12345",
    )
    db_session.add(room)
    db_session.flush()

    participant = RoomParticipantORM(user_id=dev_user.id, room_id=room.id)
    db_session.add(participant)
    db_session.commit()
    db_session.refresh(room)
    return room

