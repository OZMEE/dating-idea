from fastapi import Depends, APIRouter
from sqlalchemy.orm import Session

from app.api.dependecies import get_current_user, get_db, get_vk_auth_service
from app.models.auth import UserORM
from app.schemas.auth import RegisterRequest, LoginRequest, RefreshRequest, UserResponse, VKAuthRequest, VKAuthResponse
from app.services.vk_auth_service import VKAuthService

auth_router = APIRouter(
    prefix="/api/v1/auth",
    tags=["auth"],
    responses={404: {"description": "Not found"}},
)

@auth_router.post("/register", status_code=201)
def register(body: RegisterRequest, db: Session = Depends(get_db)):
    raise NotImplementedError


@auth_router.post("/login")
def login(body: LoginRequest, db: Session = Depends(get_db)):
    raise NotImplementedError


@auth_router.post("/refresh")
def refresh(body: RefreshRequest, db: Session = Depends(get_db)):
    raise NotImplementedError

@auth_router.get("/me", response_model=UserResponse)
def me(user: UserORM = Depends(get_current_user)):
    raise NotImplementedError

@auth_router.post("/vk", response_model=VKAuthResponse)
def auth_vk(
    body: VKAuthRequest,
    service: VKAuthService = Depends(get_vk_auth_service),
):
    token, user = service.authenticate_vk(
        code=body.code,
        code_verifier=body.code_verifier,
        device_id=body.device_id,
        redirect_uri=body.redirect_uri,
    )
    return VKAuthResponse(
        access_token=token,
        user_id=str(user.id),
        name=user.name,
        vk_id=user.vk_id,
    )