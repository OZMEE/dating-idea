from uuid import UUID
from sqlalchemy.orm import Session
from app.models.auth import UserORM


class AuthRepository:
    def __init__(self, db: Session):
        self.db = db

    def get_by_id(self, user_id: UUID) -> UserORM | None:
        return self.db.query(UserORM).filter(UserORM.id == user_id).first()

    def get_by_email(self, email: str) -> UserORM | None:
        return self.db.query(UserORM).filter(UserORM.email == email).first()

    def get_by_username(self, username: str) -> UserORM | None:
        return self.db.query(UserORM).filter(UserORM.username == username).first()

    def create_user(
        self,
        name: str,
        email: str,
        username: str,
        password_hash: str,
    ) -> UserORM:
        user = UserORM(
            name=name,
            email=email,
            username=username,
            password_hash=password_hash,
        )
        self.db.add(user)
        self.db.commit()
        self.db.refresh(user)
        return user
