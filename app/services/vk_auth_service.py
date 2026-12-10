import base64
import hashlib
import hmac
import json
import time
import urllib.parse
import urllib.request
import urllib.error
from fastapi import HTTPException, status

from app.core.config import settings
from app.models.auth import UserORM
from app.repositories.auth_repository import AuthRepository


def create_access_token(user_id: str) -> str:
    header = base64.urlsafe_b64encode(json.dumps({"alg": "HS256", "typ": "JWT"}).encode()).rstrip(b"=").decode()
    payload_data = {
        "sub": str(user_id),
        "exp": int(time.time()) + settings.JWT_EXPIRE_MINUTES * 60,
    }
    payload = base64.urlsafe_b64encode(json.dumps(payload_data).encode()).rstrip(b"=").decode()
    signing_input = f"{header}.{payload}".encode()
    signature = hmac.new(settings.JWT_SECRET_KEY.encode(), signing_input, hashlib.sha256).digest()
    encoded_sig = base64.urlsafe_b64encode(signature).rstrip(b"=").decode()
    return f"{header}.{payload}.{encoded_sig}"


def decode_access_token(token: str) -> str:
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
        return payload["sub"]
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Недействительный или просроченный токен",
        )


class VKAuthService:
    VK_TOKEN_URL = "".join(["https://id.", "vk", ".com/oauth2/auth"])
    VK_USER_INFO_URL = "".join(["https://id.", "vk", ".com/oauth2/user_info"])

    def __init__(self, repo: AuthRepository):
        self.repo = repo

    def _post_form(self, url: str, data: dict) -> dict:
        encoded = urllib.parse.urlencode(data).encode("utf-8")
        req = urllib.request.Request(
            url,
            data=encoded,
            headers={"Content-Type": "application/x-www-form-urlencoded"},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                return json.loads(resp.read().decode("utf-8"))
        except urllib.error.HTTPError as e:
            body = e.read().decode("utf-8", errors="ignore")
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Ошибка ответа VK ID: {body}",
            )
        except Exception as e:
            raise HTTPException(
                status_code=status.HTTP_502_BAD_GATEWAY,
                detail=f"Не удалось связаться с VK ID: {str(e)}",
            )

    def authenticate_vk(
        self,
        code: str,
        code_verifier: str,
        device_id: str,
        redirect_uri: str | None = None,
    ) -> tuple[str, UserORM]:
        if not settings.VK_CLIENT_ID:
            raise HTTPException(
                status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
                detail="VK_CLIENT_ID не настроен на сервере",
            )

        # 1. Обмениваем code на access_token VK
        token_resp = self._post_form(
            self.VK_TOKEN_URL,
            {
                "grant_type": "authorization_code",
                "code": code,
                "code_verifier": code_verifier,
                "client_id": settings.VK_CLIENT_ID,
                "device_id": device_id,
                "redirect_uri": redirect_uri or settings.VK_REDIRECT_URI,
            },
        )
        vk_access_token = token_resp.get("access_token")
        if not vk_access_token:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"VK не выдал access_token: {token_resp}",
            )

        # 2. Получаем данные профиля из VK ID
        user_resp = self._post_form(
            self.VK_USER_INFO_URL,
            {
                "client_id": settings.VK_CLIENT_ID,
                "access_token": vk_access_token,
            },
        )
        vk_user = user_resp.get("user")
        if not vk_user or not vk_user.get("user_id"):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail=f"Не удалось получить профиль пользователя VK: {user_resp}",
            )

        vk_id = str(vk_user["user_id"])
        first_name = vk_user.get("first_name", "")
        last_name = vk_user.get("last_name", "")
        full_name = f"{first_name} {last_name}".strip() or f"VK User {vk_id}"
        email = vk_user.get("email")

        # 3. Ищем пользователя у нас в БД или создаём нового
        user = self.repo.get_by_vk_id(vk_id)
        if not user:
            user = self.repo.create_vk_user(vk_id=vk_id, name=full_name, email=email)

        # 4. Генерируем наш JWT-токен для работы с приложением
        jwt_token = create_access_token(str(user.id))
        return jwt_token, user
