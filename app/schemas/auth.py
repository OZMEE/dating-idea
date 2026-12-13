from  datetime import datetime

from pydantic import BaseModel, EmailStr, ConfigDict, Field, field_validator
from uuid import UUID

ALLOWED_VOTES = {"like", "dislike", "yes", "no"}

class UserResponse(BaseModel):
    id: UUID
    username: str
    email: str
    name: str
    #todo докинуть остальные поля если есть
    model_config = ConfigDict(from_attributes=True)

class RegisterRequest(BaseModel):
    name: str
    email: EmailStr
    username: str
    password: str


class LoginRequest(BaseModel):
    email: EmailStr
    password: str


class RefreshRequest(BaseModel):
    refresh_token: str


class UserOut(BaseModel):
    id: UUID
    name: str
    email: str
    username: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CreateVoteRequest(BaseModel):
    option_id: UUID
    vote: str = Field(..., description="Значение голоса: like или dislike")

    @field_validator("vote")
    @classmethod
    def vote_must_be_valid(cls, value: str) -> str:
        cleaned = value.strip().lower()
        if cleaned not in ALLOWED_VOTES:
            raise ValueError("Недопустимое значение голоса. Используйте 'like' или 'dislike'")
        return cleaned

class VoteOut(BaseModel):
    id: UUID
    room_participant_id: UUID
    option_id: UUID
    vote: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class JoinRoomRequest(BaseModel):
    invite_code: str = Field(..., min_length=1, max_length=32, description="Код приглашения в комнату")

    @field_validator("invite_code")
    @classmethod
    def invite_code_must_not_be_blank(cls, value: str) -> str:
        cleaned = value.strip().upper()
        if not cleaned:
            raise ValueError("Код приглашения не может быть пустым")
        return cleaned

class TokenResponse(BaseModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"
