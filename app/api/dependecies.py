import os

from fastapi import Depends, HTTPException, status
from fastapi.security import HTTPBearer, HTTPAuthorizationCredentials
from sqlalchemy.orm import Session

from app.db.session import get_db
from app.models.auth import UserORM

from dotenv import load_dotenv

from app.repositories.option_repository import OptionRepository
from app.repositories.participant_repository import ParticipantRepository
from app.repositories.result_repository import ResultRepository
from app.repositories.room_repository import RoomRepository
from app.repositories.swipe_repository import SwipeRepository
from app.services.option_service import OptionService
from app.services.participant_service import ParticipantService
from app.services.result_service import ResultService
from app.services.room_service import RoomService
from app.services.swipe_service import SwipeService

from app.repositories.auth_repository import AuthRepository
from app.services.auth_service import AuthService, decode_jwt

security = HTTPBearer(auto_error=False)

load_dotenv()  # внедряет переменные из .env в окружение процесса
DEV_MODE = os.getenv("ENV") == "development"

def get_current_user(
    creds: HTTPAuthorizationCredentials = Depends(security),
    db: Session = Depends(get_db),
) -> UserORM:
    if creds:
        user_id = decode_jwt(creds.credentials, expected_type="access")
        user = db.query(UserORM).filter(UserORM.id == user_id).first()
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Пользователь не найден",
            )
        return user
    
    if DEV_MODE:
        user = db.query(UserORM).filter(UserORM.username == "dev_user").first()
        if not user:
            user = UserORM(
                email="dev_user@example.com",
                username="dev_user",
                name="dev_user",
                password_hash="dev_hash",
            )
            db.add(user)
            db.commit()
            db.refresh(user)
        return user
    raise HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail="Требуется авторизация",
    )

def get_room_service(db: Session = Depends(get_db)) -> RoomService:
    return RoomService(db=db, repo=RoomRepository(db), repo_participant=ParticipantRepository(db))


def get_participant_service(db: Session = Depends(get_db)) -> ParticipantService:
    return ParticipantService(db=db, repo=ParticipantRepository(db), repo_auth=AuthRepository(db))


def get_option_service(db: Session = Depends(get_db)) -> OptionService:
    return OptionService(db=db, repo=OptionRepository(db))


def get_swipe_service(db: Session = Depends(get_db)) -> SwipeService:
    return SwipeService(db=db, repo=SwipeRepository(db))


def get_result_service(db: Session = Depends(get_db)) -> ResultService:
    return ResultService(db=db, repo=ResultRepository(db))

def get_auth_service(db: Session = Depends(get_db)) -> AuthService:
    return AuthService(repo=AuthRepository(db))
