from datetime import datetime
from typing import Optional

from pydantic import BaseModel, ConfigDict, Field, field_validator
from uuid import UUID


class CreateOptionRequest(BaseModel):
    title: str = Field(..., min_length=1, max_length=120, description="Название варианта")
    description: Optional[str] = Field("", max_length=500, description="Описание варианта")

    @field_validator("title")
    @classmethod
    def title_must_not_be_blank(cls, value: str) -> str:
        cleaned = value.strip()
        if not cleaned:
            raise ValueError("Название варианта не может состоять только из пробелов")
        return cleaned

class OptionOut(BaseModel):
    id: UUID
    room_id: UUID
    participant_owner_id: Optional[UUID] = None
    title: str
    description: str
    created_at: datetime

    model_config = ConfigDict(from_attributes=True)