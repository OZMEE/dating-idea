from datetime import datetime, timezone
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator
from uuid import UUID

class RoomOut(BaseModel):
    id: UUID
    owner_id: UUID
    title: str
    status: str
    limit_participants: Optional[int] = None
    deadline: Optional[datetime] = None
    invite_code: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)


class CreateRoomRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=100, description="Название комнаты")
    limit_participants: Optional[int] = Field(None, ge=2, le=100, description="Лимит участников (от 2 до 100)")
    deadline: Optional[datetime] = Field(None, description="Дедлайн голосования (UTC)")

    @field_validator("title")
    @classmethod
    def title_must_not_be_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Название комнаты не может состоять только из пробелов")
        return cleaned

    @field_validator("deadline")
    @classmethod
    def deadline_must_be_in_future(cls, value: Optional[datetime]) -> Optional[datetime]:
        if value is not None:
            now = datetime.now(timezone.utc)
            check_value = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
            if check_value <= now:
                raise ValueError("Дедлайн должен быть в будущем")
        return value


class UpdateRoomRequest(BaseModel):
    title: Optional[str] = Field(None, min_length=1, max_length=100, description="Новое название комнаты")
    limit_participants: Optional[int] = Field(None, ge=2, le=100, description="Новый лимит участников (от 2 до 100)")
    deadline: Optional[datetime] = Field(None, description="Новый дедлайн голосования (UTC)")

    @field_validator("title")
    @classmethod
    def title_must_not_be_blank(cls, value: Optional[str]) -> Optional[str]:
        if value is not None:
            cleaned = value.strip()
            if not cleaned:
                raise ValueError("Название комнаты не может состоять только из пробелов")
            return cleaned
        return value

    @field_validator("deadline")
    @classmethod
    def deadline_must_be_in_future(cls, value: Optional[datetime]) -> Optional[datetime]:
        if value is not None:
            now = datetime.now(timezone.utc)
            check_value = value if value.tzinfo is not None else value.replace(tzinfo=timezone.utc)
            if check_value <= now:
                raise ValueError("Дедлайн должен быть в будущем")
        return value