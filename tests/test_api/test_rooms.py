from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi.testclient import TestClient

from app.models.room import RoomORM


def test_list_rooms_empty(client: TestClient):
    response = client.get("/api/v1/rooms")
    assert response.status_code == 200
    assert response.json() == []


def test_list_rooms_with_existing_room(client: TestClient, open_room: RoomORM):
    response = client.get("/api/v1/rooms")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["id"] == str(open_room.id)


def test_create_room_success(client: TestClient):
    future_deadline = (datetime.now(timezone.utc) + timedelta(days=2)).isoformat()
    response = client.post(
        "/api/v1/rooms",
        json={"title": "  Свидание  ", "limit_participants": 4, "deadline": future_deadline},
    )
    assert response.status_code == 201
    data = response.json()
    assert data["title"] == "Свидание"
    assert data["status"] == "open"
    assert data["limit_participants"] == 4
    assert len(data["invite_code"]) == 8


def test_create_room_validation_error(client: TestClient):
    response = client.post("/api/v1/rooms", json={"title": "   ", "limit_participants": 1})
    assert response.status_code == 422


def test_get_room_success(client: TestClient, open_room: RoomORM):
    response = client.get(f"/api/v1/rooms/{open_room.id}")
    assert response.status_code == 200
    assert response.json()["id"] == str(open_room.id)


def test_get_room_not_found(client: TestClient):
    response = client.get(f"/api/v1/rooms/{uuid4()}")
    assert response.status_code == 404


def test_update_room_success(client: TestClient, open_room: RoomORM):
    response = client.patch(
        f"/api/v1/rooms/{open_room.id}",
        json={"title": "Обновлённая комната", "limit_participants": 8},
    )
    assert response.status_code == 200
    assert response.json()["title"] == "Обновлённая комната"
    assert response.json()["limit_participants"] == 8


def test_update_closed_room_fails(client: TestClient, closed_room: RoomORM):
    response = client.patch(f"/api/v1/rooms/{closed_room.id}", json={"title": "Новое"})
    assert response.status_code == 400


def test_close_room_success(client: TestClient, open_room: RoomORM):
    response = client.post(f"/api/v1/rooms/{open_room.id}/close")
    assert response.status_code == 200
    assert response.json()["status"] == "closed"


def test_close_already_closed_room_fails(client: TestClient, closed_room: RoomORM):
    response = client.post(f"/api/v1/rooms/{closed_room.id}/close")
    assert response.status_code == 400


def test_delete_room_success(client: TestClient, open_room: RoomORM):
    response = client.delete(f"/api/v1/rooms/{open_room.id}")
    assert response.status_code == 204
