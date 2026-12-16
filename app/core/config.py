import os
from dataclasses import dataclass

@dataclass(frozen=True)
class Settings:
    DB_PORT: int
    DB_HOST: str
    DB_NAME: str
    DB_USERNAME: str
    DB_PASSWORD: str
    JWT_SECRET_KEY: str
    ACCESS_TOKEN_EXPIRE_MINUTES: int
    REFRESH_TOKEN_EXPIRE_DAYS: int

def get_settings() -> Settings:
    return Settings(
        DB_PORT=int(os.environ.get("DB_PORT", 5432)),
        DB_HOST=os.environ.get("DB_HOST", "db"),
        DB_USERNAME=os.environ.get("DB_USERNAME", "user"),
        DB_PASSWORD=os.environ.get("DB_PASSWORD", "password"),
        DB_NAME=os.environ.get("DB_NAME", "dating-ideas"),
        JWT_SECRET_KEY=os.environ.get("JWT_SECRET_KEY", "change-me-super-secret-key"),
        ACCESS_TOKEN_EXPIRE_MINUTES=int(os.environ.get("ACCESS_TOKEN_EXPIRE_MINUTES", 30)),
        REFRESH_TOKEN_EXPIRE_DAYS=int(os.environ.get("REFRESH_TOKEN_EXPIRE_DAYS", 7)),
    )

settings = get_settings()

print(settings)