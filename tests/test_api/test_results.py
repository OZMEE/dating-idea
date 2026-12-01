from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.models.auth import UserORM
from app.models.option import OptionORM
from app.models.participant import RoomParticipantORM
from app.models.room import RoomORM
from app.models.vote import VoteORM


def test_get_room_stats_success(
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
    db_session.add(VoteORM(room_participant_id=participant.id, option_id=sample_option.id, vote="like"))
    db_session.commit()

    response = client.get(f"/api/v1/rooms/{open_room.id}/stats")
    assert response.status_code == 200
    data = response.json()
    assert data["room_id"] == str(open_room.id)
    assert len(data["options"]) == 1
    assert len(data["options"][0]["votes"]) == 1
    assert data["options"][0]["votes"][0]["vote"] == "like"


def test_get_room_results_success(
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
    db_session.add(VoteORM(room_participant_id=participant.id, option_id=sample_option.id, vote="like"))
    db_session.commit()

    response = client.get(f"/api/v1/rooms/{open_room.id}/results")
    assert response.status_code == 200
    data = response.json()
    assert data["winner"]["option_id"] == str(sample_option.id)
    assert data["winner"]["likes"] == 1
    assert len(data["ranking"]) == 1
