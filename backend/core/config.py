import tomllib
from pathlib import Path

from .schemas import ProviderConfig

ROOT = Path(__file__).resolve().parents[2]
LANGUAGES = {
    "zh": "简体中文", "zh-Hant": "繁體中文", "yue": "粤语", "en": "English",
    "ja": "日本語", "ko": "한국어", "ar": "العربية", "fr": "Français",
    "de": "Deutsch", "es": "Español",
}


def load_default_provider() -> ProviderConfig:
    try:
        with (ROOT / "config.local.toml").open("rb") as source:
            return ProviderConfig.model_validate(tomllib.load(source)["provider"])
    except (OSError, ValueError, KeyError):
        return ProviderConfig()
