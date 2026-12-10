import os
from dataclasses import dataclass

@dataclass(frozen=True)
class Settings:
    DB_PORT: int
    DB_HOST: str
    DB_NAME: str
    DB_USERNAME: str
    DB_PASSWORD: str
    VK_CLIENT_ID: str
    VK_REDIRECT_URI: str
    JWT_SECRET_KEY: str
    JWT_EXPIRE_MINUTES: int

def get_settings() -> Settings:
    return Settings(
        DB_PORT=int(os.environ.get("DB_PORT", 5432)),
        DB_HOST=os.environ.get("DB_HOST", "db"),
        DB_USERNAME=os.environ.get("DB_USERNAME", "user"),
        DB_PASSWORD=os.environ.get("DB_PASSWORD", "password"),
        DB_NAME=os.environ.get("DB_NAME", "dating-ideas"),
        VK_CLIENT_ID=os.environ.get("VK_CLIENT_ID", ""),
        VK_REDIRECT_URI=os.environ.get("VK_REDIRECT_URI", "http://localhost:5173/auth/vk"),
        JWT_SECRET_KEY=os.environ.get("JWT_SECRET_KEY", "change-me-super-secret-key"),
        JWT_EXPIRE_MINUTES=int(os.environ.get("JWT_EXPIRE_MINUTES", 10080)),  # 7 дней
    )

settings = get_settings()

print(settings)