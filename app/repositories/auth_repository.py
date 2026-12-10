from sqlalchemy.orm import Session
from app.models.auth import UserORM

class AuthRepository:
    def __init__(self, db: Session):
        self.db = db

    def get_by_id(self, user_id) -> UserORM | None:
        return self.db.query(UserORM).filter(UserORM.id == user_id).first()

    def get_by_vk_id(self, vk_id: str) -> UserORM | None:
        return self.db.query(UserORM).filter(UserORM.vk_id == vk_id).first()

    def create_vk_user(self, vk_id: str, name: str, email: str | None = None) -> UserORM:
        user = UserORM(
            vk_id=vk_id,
            name=name,
            username=f"vk_{vk_id}",
            email=email or f"vk_{vk_id}@vk.local",
            password_hash=None,
        )
        self.db.add(user)
        self.db.commit()
        self.db.refresh(user)
        return user
