from fastapi.testclient import TestClient

from app.models.option import OptionORM
from app.models.room import RoomORM


def test_add_option_success(client: TestClient, open_room: RoomORM):
    response = client.post(
        f"/api/v1/rooms/{open_room.id}/options",
        json={"title": "  Ужин в ресторане  ", "description": "Итальянская кухня"},
    )
    assert response.status_code == 201
    data = response.json()
    assert data["title"] == "Ужин в ресторане"
    assert data["description"] == "Итальянская кухня"


def test_add_option_in_closed_room_fails(client: TestClient, closed_room: RoomORM):
    response = client.post(
        f"/api/v1/rooms/{closed_room.id}/options",
        json={"title": "Прогулка"},
    )
    assert response.status_code == 400


def test_add_option_validation_error(client: TestClient, open_room: RoomORM):
    response = client.post(f"/api/v1/rooms/{open_room.id}/options", json={"title": "   "})
    assert response.status_code == 422


def test_list_options_success(client: TestClient, open_room: RoomORM, sample_option: OptionORM):
    response = client.get(f"/api/v1/rooms/{open_room.id}/options")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["id"] == str(sample_option.id)


def test_delete_option_success(client: TestClient, open_room: RoomORM, sample_option: OptionORM):
    response = client.delete(f"/api/v1/rooms/{open_room.id}/options/{sample_option.id}")
    assert response.status_code == 204

def test_add_option_after_deadline_fails(client: TestClient, expired_room: RoomORM):
    response = client.post(
        f"/api/v1/rooms/{expired_room.id}/options",
        json={"title": "Вариант после дедлайна"},
    )
    assert response.status_code == 400
