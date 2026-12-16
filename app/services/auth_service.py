import base64
import hashlib
import hmac
import json
import os
import time
from uuid import UUID
from fastapi import HTTPException, status

from app.core.config import settings
from app.models.auth import UserORM
from app.repositories.auth_repository import AuthRepository


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    pwd_hash = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, 100_000)
    return f"{salt.hex()}:{pwd_hash.hex()}"


def verify_password(plain_password: str, stored_hash: str) -> bool:
    try:
        salt_hex, hash_hex = stored_hash.split(":")
        salt = bytes.fromhex(salt_hex)
        expected_hash = bytes.fromhex(hash_hex)
        actual_hash = hashlib.pbkdf2_hmac("sha256", plain_password.encode("utf-8"), salt, 100_000)
        return hmac.compare_digest(actual_hash, expected_hash)
    except Exception:
        return False


def _create_jwt(user_id: UUID, token_type: str, expires_seconds: int) -> str:
    header = base64.urlsafe_b64encode(
        json.dumps({"alg": "HS256", "typ": "JWT"}).encode()
    ).rstrip(b"=").decode()
    payload_data = {
        "sub": str(user_id),
        "type": token_type,
        "exp": int(time.time()) + expires_seconds,
    }
    payload = base64.urlsafe_b64encode(
        json.dumps(payload_data).encode()
    ).rstrip(b"=").decode()
    signing_input = f"{header}.{payload}".encode()
    signature = hmac.new(settings.JWT_SECRET_KEY.encode(), signing_input, hashlib.sha256).digest()
    encoded_sig = base64.urlsafe_b64encode(signature).rstrip(b"=").decode()
    return f"{header}.{payload}.{encoded_sig}"


def decode_jwt(token: str, expected_type: str) -> UUID:
    try:
        header_b64, payload_b64, sig_b64 = token.split(".")
        signing_input = f"{header_b64}.{payload_b64}".encode()
        expected_sig = hmac.new(settings.JWT_SECRET_KEY.encode(), signing_input, hashlib.sha256).digest()
        expected_sig_b64 = base64.urlsafe_b64encode(expected_sig).rstrip(b"=").decode()
        if not hmac.compare_digest(sig_b64, expected_sig_b64):
            raise ValueError("Invalid signature")

        padded = payload_b64 + "=" * (-len(payload_b64) % 4)
        payload = json.loads(base64.urlsafe_b64decode(padded))
        if payload.get("exp", 0) < int(time.time()):
            raise ValueError("Token expired")
        if payload.get("type") != expected_type:
            raise ValueError("Invalid token type")
        return UUID(payload["sub"])
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Недействительный или просроченный токен",
        )


class AuthService:
    def __init__(self, repo: AuthRepository):
        self.repo = repo

    def _issue_tokens(self, user_id: UUID) -> dict[str, str]:
        access_token = _create_jwt(
            user_id=user_id,
            token_type="access",
            expires_seconds=settings.ACCESS_TOKEN_EXPIRE_MINUTES * 60,
        )
        refresh_token = _create_jwt(
            user_id=user_id,
            token_type="refresh",
            expires_seconds=settings.REFRESH_TOKEN_EXPIRE_DAYS * 86400,
        )
        return {
            "access_token": access_token,
            "refresh_token": refresh_token,
            "token_type": "bearer",
        }

    def register(self, name: str, email: str, username: str, password: str) -> dict[str, str]:
        if self.repo.get_by_email(email):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Пользователь с таким email уже существует",
            )
        if self.repo.get_by_username(username):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Пользователь с таким username уже существует",
            )

        password_hash = hash_password(password)
        user = self.repo.create_user(
            name=name,
            email=email,
            username=username,
            password_hash=password_hash,
        )
        return self._issue_tokens(user.id)

    def login(self, email: str, password: str) -> dict[str, str]:
        user = self.repo.get_by_email(email)
        if not user or not verify_password(password, user.password_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Неверный email или пароль",
            )
        return self._issue_tokens(user.id)

    def refresh(self, refresh_token: str) -> dict[str, str]:
        user_id = decode_jwt(refresh_token, expected_type="refresh")
        user = self.repo.get_by_id(user_id)
        if not user:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Пользователь не найден",
            )
        return self._issue_tokens(user.id)
