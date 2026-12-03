from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.auth import UserORM
from app.models.option import OptionORM
from app.models.participant import RoomParticipantORM
from app.models.room import RoomORM
from app.models.vote import VoteORM


def test_get_deck_returns_unvoted_options(client: TestClient, open_room: RoomORM, sample_option: OptionORM):
    response = client.get(f"/api/v1/rooms/{open_room.id}/deck")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["id"] == str(sample_option.id)


def test_swipe_option_success(client: TestClient, open_room: RoomORM, sample_option: OptionORM):
    response = client.patch(
        f"/api/v1/rooms/{open_room.id}/swipes",
        json={"option_id": str(sample_option.id), "vote": "LIKE"},
    )
    assert response.status_code == 200
    data = response.json()
    assert data["option_id"] == str(sample_option.id)
    assert data["vote"] == "like"


def test_swipe_validation_error(client: TestClient, open_room: RoomORM, sample_option: OptionORM):
    response = client.patch(
        f"/api/v1/rooms/{open_room.id}/swipes",
        json={"option_id": str(sample_option.id), "vote": "maybe"},
    )
    assert response.status_code == 422


def test_get_my_swipes_success(
    client: TestClient,
    db_session: Session,
    open_room: RoomORM,
    dev_user: UserORM,
    sample_option: OptionORM,
):
    participant = (
        db_session.query(RoomParticipantORM)
        .filter(RoomParticipantORM.room_id == open_room.id, RoomParticipantORM.user_id == dev_user.id)
        .first()
    )
    vote = VoteORM(room_participant_id=participant.id, option_id=sample_option.id, vote="like")
    db_session.add(vote)
    db_session.commit()

    response = client.get(f"/api/v1/rooms/{open_room.id}/me")
    assert response.status_code == 200
    data = response.json()
    assert len(data) == 1
    assert data[0]["vote"] == "like"

def test_swipe_after_deadline_fails(
    client: TestClient,
    db_session: Session,
    expired_room: RoomORM,
    dev_user: UserORM,
):
    participant = (
        db_session.query(RoomParticipantORM)
        .filter(RoomParticipantORM.room_id == expired_room.id, RoomParticipantORM.user_id == dev_user.id)
        .first()
    )
    option = OptionORM(
        room_id=expired_room.id,
        participant_owner_id=participant.id,
        title="Поздний вариант",
        description="",
    )
    db_session.add(option)
    db_session.commit()
    db_session.refresh(option)

    response = client.patch(
        f"/api/v1/rooms/{expired_room.id}/swipes",
        json={"option_id": str(option.id), "vote": "like"},
    )
    assert response.status_code == 400

