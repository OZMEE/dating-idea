from fastapi import Depends, APIRouter
from sqlalchemy.orm import Session

from app.api.dependecies import get_current_user, get_auth_service
from app.models.auth import UserORM
from app.schemas.auth import RegisterRequest, LoginRequest, RefreshRequest, UserResponse, TokenResponse
from app.services.auth_service import AuthService

auth_router = APIRouter(
    prefix="/api/v1/auth",
    tags=["auth"],
    responses={404: {"description": "Not found"}},
)

@auth_router.post("/register", response_model=TokenResponse, status_code=201)
def register(body: RegisterRequest, service: AuthService = Depends(get_auth_service)):
    return service.register(
        name=body.name,
        email=body.email,
        username=body.username,
        password=body.password,
    )

@auth_router.post("/login", response_model=TokenResponse)
def login(body: LoginRequest, service: AuthService = Depends(get_auth_service)):
    return service.login(email=body.email, password=body.password)


@auth_router.post("/refresh", response_model=TokenResponse)
def refresh(body: RefreshRequest, service: AuthService = Depends(get_auth_service)):
    return service.refresh(refresh_token=body.refresh_token)

@auth_router.get("/me", response_model=UserResponse)
def me(user: UserORM = Depends(get_current_user)):
    return user