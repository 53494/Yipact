import re
import secrets
from collections.abc import Container

from fastapi import HTTPException


def normalize_code(value: str) -> str:
    code = re.sub(r"[\s-]", "", value)
    if not re.fullmatch(r"[0-9]{9}", code):
        raise HTTPException(422, "请输入九位数字会议码。")
    return code


def format_code(code: str) -> str:
    return f"{code[:3]}-{code[3:6]}-{code[6:]}"


def generate_code(active: Container[str]) -> str:
    while True:
        code = f"{secrets.randbelow(10**9):09d}"
        if code not in active:
            return code
