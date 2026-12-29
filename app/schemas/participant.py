from uuid import UUID
from datetime import datetime

class ParticipantDto:
    id: UUID
    user_name: str
    room_id: UUID
    joined_at: datetime