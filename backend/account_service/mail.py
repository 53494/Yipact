import os
import smtplib
import ssl
import tomllib
from email.message import EmailMessage
from email.utils import formataddr

from ..core.config import ROOT
from ..core.errors import ApiError


class SmtpMailer:
    def __init__(self):
        try:
            with (ROOT / "config.local.toml").open("rb") as source:
                settings = tomllib.load(source).get("smtp", {})
        except (ValueError, OSError):
            settings = {}
        self.host = os.getenv("YIPACT_SMTP_HOST", settings.get("host", ""))
        self.security = os.getenv("YIPACT_SMTP_SECURITY", settings.get("security", "starttls")).lower()
        default_port = 465 if self.security == "ssl" else 587
        self.port = os.getenv("YIPACT_SMTP_PORT", settings.get("port", default_port))
        self.username = os.getenv("YIPACT_SMTP_USERNAME", settings.get("username", ""))
        self.password = os.getenv("YIPACT_SMTP_PASSWORD", settings.get("password", ""))
        self.sender = os.getenv("YIPACT_SMTP_FROM", settings.get("sender", self.username))

    def check_ready(self):
        if not self.host or not self.sender or self.security not in {"ssl", "starttls", "local"}:
            raise unavailable()
        if self.security == "local" and self.host not in {"127.0.0.1", "::1", "localhost"}:
            raise unavailable()
        if bool(self.username) != bool(self.password):
            raise unavailable()

    def __call__(self, email: str, purpose: str, code: str):
        self.check_ready()
        label = "注册账号" if purpose == "register" else "重置密码"
        english = "verify your email" if purpose == "register" else "reset your password"
        msg = EmailMessage()
        try:
            msg["From"] = formataddr(("译拍即合 Yipact", self.sender))
            msg["To"] = email
            msg["Subject"] = f"译拍即合 Yipact · {label} / {english.capitalize()}"
            msg.set_content(f"您正在译拍即合 Yipact {label}。验证码为 {code}，10 分钟内有效。\n"
                            "如果并非您本人操作，请忽略这封邮件。\n\n"
                            f"Use {code} to {english} in Yipact within 10 minutes.\n"
                            "If you did not request this, you can ignore this email.")
            port = int(self.port)
            if self.security == "ssl":
                client = smtplib.SMTP_SSL(self.host, port, timeout=10, context=ssl.create_default_context())
            else:
                client = smtplib.SMTP(self.host, port, timeout=10)
            with client:
                if self.security == "starttls":
                    client.starttls(context=ssl.create_default_context())
                if self.username:
                    client.login(self.username, self.password)
                client.send_message(msg)
        except (ValueError, OSError, smtplib.SMTPException, OverflowError):
            raise unavailable() from None


def unavailable():
    return ApiError(503, "email_unavailable", "邮件暂时无法发送，请稍后重试或联系管理员。")
