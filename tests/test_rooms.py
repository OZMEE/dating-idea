from datetime import datetime, timedelta, timezone
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

from app.api.dependecies import get_db
from app.main import app
from app.models.base import Base

@pytest.fixture()
def client():
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    app.dependency_overrides[get_db] = override_get_db
    with TestClient(app) as test_client:
        yield test_client
    app.dependency_overrides.clear()

def test_list_rooms_returns_empty_list(client: TestClient):
    response = client.get("/api/v1/rooms")
    assert response.status_code == 200
    assert response.json() == []

def test_create_and_list_room(client: TestClient):
    future_deadline = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    payload = {
        "title": "  Куда пойти в пятницу?  ",
        "limit_participants": 5,
        "deadline": future_deadline,
    }
    create_resp = client.post("/api/v1/rooms", json=payload)
    assert create_resp.status_code == 201
    data = create_resp.json()
    assert data["title"] == "Куда пойти в пятницу?"
    assert data["status"] == "open"
    assert data["limit_participants"] == 5
    assert len(data["invite_code"]) == 8

    list_resp = client.get("/api/v1/rooms")
    assert list_resp.status_code == 200
    rooms = list_resp.json()
    assert len(rooms) == 1
    assert rooms[0]["id"] == data["id"]


def test_create_room_validation_errors(client: TestClient):
    # Пустое название из пробелов
    resp_blank = client.post("/api/v1/rooms", json={"title": "   "})
    assert resp_blank.status_code == 422

    # Лимит меньше 2
    resp_limit = client.post("/api/v1/rooms", json={"title": "Кино", "limit_participants": 1})
    assert resp_limit.status_code == 422

    # Дедлайн в прошлом
    past_deadline = (datetime.now(timezone.utc) - timedelta(hours=1)).isoformat()
    resp_past = client.post("/api/v1/rooms", json={"title": "Кино", "deadline": past_deadline})
    assert resp_past.status_code == 422


def test_get_room_by_id_and_not_found(client: TestClient):
    create_resp = client.post("/api/v1/rooms", json={"title": "Ужин"})
    room_id = create_resp.json()["id"]

    get_resp = client.get(f"/api/v1/rooms/{room_id}")
    assert get_resp.status_code == 200
    assert get_resp.json()["id"] == room_id
    assert get_resp.json()["title"] == "Ужин"

    missing_resp = client.get(f"/api/v1/rooms/{uuid4()}")
    assert missing_resp.status_code == 404


def test_update_and_close_room(client: TestClient):
    create_resp = client.post("/api/v1/rooms", json={"title": "Старое название", "limit_participants": 4})
    room_id = create_resp.json()["id"]

    # Обновление открытой комнаты
    patch_resp = client.patch(
        f"/api/v1/rooms/{room_id}",
        json={"title": "Новое название", "limit_participants": 6},
    )
    assert patch_resp.status_code == 200
    assert patch_resp.json()["title"] == "Новое название"
    assert patch_resp.json()["limit_participants"] == 6

    # Закрытие комнаты
    close_resp = client.post(f"/api/v1/rooms/{room_id}/close")
    assert close_resp.status_code == 200
    assert close_resp.json()["status"] == "closed"

    # Повторное закрытие закрытой комнаты -> 400
    close_again = client.post(f"/api/v1/rooms/{room_id}/close")
    assert close_again.status_code == 400

    # Редактирование закрытой комнаты -> 400
    patch_closed = client.patch(f"/api/v1/rooms/{room_id}", json={"title": "Попытка"})
    assert patch_closed.status_code == 400


def test_delete_room(client: TestClient):
    create_resp = client.post("/api/v1/rooms", json={"title": "Временная комната"})
    room_id = create_resp.json()["id"]

    del_resp = client.delete(f"/api/v1/rooms/{room_id}")
    assert del_resp.status_code == 204

    get_after_del = client.get(f"/api/v1/rooms/{room_id}")
    assert get_after_del.status_code == 404