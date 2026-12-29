from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.auth import UserORM
from app.models.participant import RoomParticipantORM
from app.models.room import RoomORM


def test_join_room_success(client: TestClient, db_session: Session, second_user: UserORM):
    room = RoomORM(
        owner_id=second_user.id,
        title="Чужая комната",
        status="open",
        limit_participants=5,
        invite_code="JOIN7777",
    )
    db_session.add(room)
    db_session.flush()
    db_session.add(RoomParticipantORM(user_id=second_user.id, room_id=room.id))
    db_session.commit()

    response = client.post("/api/v1/rooms/participants/join", json={"invite_code": "join7777"})
    assert response.status_code == 200
    assert response.json()["id"] == str(room.id)

def test_get_all_participant_by_room_id_success(client: TestClient, db_session: Session, second_user: UserORM):
    name = "ruslan"
    username = "testoviy username"
    email = "asd@mail.ru"
    password_hash = "hash"

    room = RoomORM(
        owner_id=second_user.id,
        title="Чужая комната",
        status="open",
        limit_participants=5,
        invite_code="JOIN7777",
    )
    db_session.add(room)
    db_session.flush()
    db_session.add(RoomParticipantORM(user_id=second_user.id, room_id=room.id))


    user = UserORM(
        name=name,
        username=username,
        email=email,
        password_hash=password_hash,
    )
    db_session.add(user)
    db_session.flush()

    db_session.add(RoomParticipantORM(user_id=user.id, room_id=room.id))
    db_session.commit()

    response = client.get(f"/api/v1/rooms/{room.id}/participants")
    assert response.status_code == 200
    assert len(response.json()["participants"]) == 2
    assert name, second_user.name in (response.json()["participants"][0]["user_name"])


def test_join_room_already_member(client: TestClient, open_room: RoomORM):
    response = client.post("/api/v1/rooms/participants/join", json={"invite_code": open_room.invite_code})
    assert response.status_code == 400


def test_join_closed_room_fails(client: TestClient, db_session: Session, second_user: UserORM):
    room = RoomORM(
        owner_id=second_user.id,
        title="Закрытая чужая",
        status="closed",
        invite_code="DEAD0000",
    )
    db_session.add(room)
    db_session.commit()

    response = client.post("/api/v1/rooms/participants/join", json={"invite_code": "DEAD0000"})
    assert response.status_code == 400


def test_remove_participant_success(
    client: TestClient,
    db_session: Session,
    open_room: RoomORM,
    second_user: UserORM,
):
    guest = RoomParticipantORM(user_id=second_user.id, room_id=open_room.id)
    db_session.add(guest)
    db_session.commit()
    db_session.refresh(guest)

    response = client.delete(f"/api/v1/rooms/{open_room.id}/participants/{guest.id}")
    assert response.status_code == 204


def test_remove_owner_fails(client: TestClient, db_session: Session, open_room: RoomORM, dev_user: UserORM):
    owner_part = (
        db_session.query(RoomParticipantORM)
        .filter(RoomParticipantORM.room_id == open_room.id, RoomParticipantORM.user_id == dev_user.id)
        .first()
    )
    response = client.delete(f"/api/v1/rooms/{open_room.id}/participants/{owner_part.id}")
    assert response.status_code == 400
