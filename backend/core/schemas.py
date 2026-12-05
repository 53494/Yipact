"""Public wire types and validation shared by API and model boundaries."""
import re
from typing import Annotated, Literal
from urllib.parse import urlsplit, urlunsplit
from uuid import UUID

from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field, SecretStr, StringConstraints, model_validator


def normalize_url(value: str) -> str:
    url = urlsplit(value.strip())
    if (url.scheme not in ("http", "https") or not url.hostname or url.username is not None
            or url.query or url.fragment or url.port == 0 or "\\" in value
            or any(c.isspace() for c in value.strip())):
        raise ValueError("模型接口地址无效。")
    path = url.path.rstrip("/").removesuffix("/chat/completions")
    return urlunsplit((url.scheme, url.netloc, path, "", ""))


Url = Annotated[str, Field(max_length=2048), AfterValidator(normalize_url)]
ShortText = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=256)]
Text = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=16000)]
Language = Literal["zh", "zh-Hant", "yue", "en", "ja", "ko", "ar", "fr", "de", "es"]
Role = Literal["host", "guest"]
Status = Literal["pending", "translating", "ready", "failed"]


class Schema(BaseModel):
    model_config = ConfigDict(extra="forbid")


class ProviderPublic(Schema):
    base_url: str
    model: str
    has_key: bool
    configured: bool
    using_default: bool


class ProviderConfig(Schema):
    base_url: Url = "https://api.openai.com/v1"
    model: str = Field(default="", max_length=256)
    api_key: SecretStr = Field(default_factory=lambda: SecretStr(""), max_length=8192)

    def public(self, using_default: bool) -> dict:
        return ProviderPublic(base_url=self.base_url, model=self.model,
                              has_key=bool(self.api_key.get_secret_value()),
                              configured=bool(self.model.strip()), using_default=using_default).model_dump()


class LLMSettings(Schema):
    base_url: Url
    model: ShortText
    api_key: SecretStr | None = Field(default=None, max_length=8192)


class UseDefault(Schema):
    use_default: Literal[True]


class LanguageUpdate(Schema):
    language: Language


class CreateMeeting(Schema):
    language: Language | None = None
    title: Annotated[str, StringConstraints(strip_whitespace=True, max_length=256)] = ""
    doc_ids: list[ShortText] = Field(default_factory=list, max_length=100)


class JoinMeeting(Schema):
    code: ShortText
    language: Language | None = None


class Question(Schema):
    text: Text


class Utterance(Question):
    request_id: UUID


class Selection(Schema):
    message_id: ShortText
    view: Literal["original", "translation"]
    selection: str = Field(min_length=1, max_length=16000)
    selection_start: int | None = Field(default=None, ge=0)


class DocRef(Schema):
    doc_id: ShortText
    filename: ShortText
    chunk_id: ShortText
    excerpt: str = Field(min_length=1, max_length=1000)
    start_line: int | None = Field(default=None, ge=1, exclude_if=lambda v: v is None)
    end_line: int | None = Field(default=None, ge=1, exclude_if=lambda v: v is None)
    start_offset: int | None = Field(default=None, ge=0, exclude_if=lambda v: v is None)
    end_offset: int | None = Field(default=None, ge=0, exclude_if=lambda v: v is None)
    matched_text: str | None = Field(default=None, max_length=1000, exclude_if=lambda v: v is None)


class Segment(Schema):
    text: str = Field(min_length=1, max_length=32000)
    kind: Literal["plain", "term", "phrase", "doc_ref"] = "plain"
    note: str | None = Field(default=None, max_length=4000)
    refs: list[DocRef] = Field(default_factory=list, max_length=24)

    @model_validator(mode="after")
    def normalize_annotation(self):
        self.note = (self.note or "").strip() or None
        if self.kind == "plain":
            if self.refs:
                self.kind = "doc_ref"
            elif self.note:
                self.kind = "phrase"
        if self.kind == "doc_ref" and not self.refs:
            raise ValueError("资料标注缺少文档引用。")
        return self


def clean_insight(value):
    if isinstance(value, str):
        value = value.strip()
        if value.casefold() in {"", "none", "null", "无", "n/a", "暂无"}:
            return None
    return value


def clean_questions(values):
    if clean_insight(values) is None:
        return []
    if isinstance(values, list):
        return [item for value in values if (item := clean_insight(value)) is not None][:3]
    return values


InsightText = Annotated[str | None, BeforeValidator(clean_insight)]


class MessageInsights(Schema):
    subtext: InsightText = None
    risk: InsightText = None
    suggested_questions: Annotated[list[str], BeforeValidator(clean_questions)] = Field(
        default_factory=list, max_length=3)
    uncertainty: InsightText = None


class TranslationPayload(Schema):
    segments: list[Segment] = Field(min_length=1, max_length=1024)
    insights: MessageInsights = Field(default_factory=MessageInsights)

    @model_validator(mode="after")
    def require_text(self):
        if not any(part.text.strip() for part in self.segments):
            raise ValueError("译文为空。")
        return self


class DocumentInfo(Schema):
    doc_id: str
    filename: str
    size_bytes: int
    status: Literal["ready"] = "ready"
    chunk_count: int
    summary: str
    keywords: list[str]


class DocumentLine(Schema):
    line_no: int = Field(ge=1)
    text: str
    start_offset: int = Field(ge=0)
    end_offset: int = Field(ge=0)


class DocumentChunkRange(Schema):
    chunk_id: ShortText
    start_line: int = Field(ge=1)
    end_line: int = Field(ge=1)
    start_offset: int = Field(ge=0)
    end_offset: int = Field(ge=0)


class DocumentView(Schema):
    doc_id: str
    filename: str
    file_type: str
    size_bytes: int
    summary: str
    keywords: list[str]
    line_count: int
    full_text: str
    lines: list[DocumentLine]
    chunks: list[DocumentChunkRange]
    csv_headers: list[str] | None = None
    csv_rows: list[list[str]] | None = Field(default=None, exclude_if=lambda v: v is None)
    csv_display_rows: list[list[str]] | None = Field(default=None, exclude_if=lambda v: v is None)
    preview: dict | None = Field(default=None, exclude_if=lambda v: v is None)


class Documents(Schema):
    documents: list[DocumentInfo]


class Profile(Schema):
    language: Language
    display_name: str
    llm: ProviderPublic


class MeetingInfo(Schema):
    code: str
    round_id: int = Field(default=1, ge=1)
    formatted_code: str
    status: Literal["waiting", "active", "ended"]
    role: Role


class Bootstrap(Schema):
    client_id: str
    languages: dict[str, str]
    profile: Profile
    active_meeting: MeetingInfo | None


class PublicParticipant(Schema):
    role: Role
    language: Language
    online: bool
    joined_at: str
    display_name: str = ""


class ProjectedMessage(Schema):
    id: str
    request_id: str
    is_mine: bool
    sender_role: Role
    source_lang: Language
    target_lang: Language | None
    original: str
    translation: str
    segments: list[Segment]
    refs: list[DocRef]
    insights: MessageInsights | None = None
    translation_status: Status
    translation_error: str | None
    created_at: str


class MessageResponse(Schema):
    message: ProjectedMessage


MemoContent = Annotated[str, Field(max_length=100_000)]


class MemoUpdate(Schema):
    content: MemoContent


class MemoData(MemoUpdate):
    updated_at: str


class MemoAssistRequest(Schema):
    current_content: MemoContent | None = None
    instruction: str | None = Field(default=None, max_length=16000)


class MemoExportRequest(Schema):
    format: Literal["txt", "docx", "pdf"]
    content: MemoContent | None = None
    filename: str | None = Field(default=None, max_length=256)


class Snapshot(MeetingInfo):
    title: str
    me: PublicParticipant
    peer: PublicParticipant | None
    documents: list[DocumentInfo]
    messages: list[ProjectedMessage]
    memo: MemoData


class SideReply(Schema):
    side_id: str
    reply: str


_EMAIL_LOCAL = re.compile(r"[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*")
_DOMAIN_LABEL = re.compile(r"[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?")


def validate_email(address: str) -> str:
    local, separator, domain = address.rpartition("@")
    labels = domain.split(".")
    if (not separator or len(local) > 64 or not _EMAIL_LOCAL.fullmatch(local)
            or len(labels) < 2 or not all(_DOMAIN_LABEL.fullmatch(part) for part in labels)):
        raise ValueError("请填写有效的联系邮箱。")
    return address


class FeedbackCreate(Schema):
    content: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=4000)]
    email: Annotated[str, StringConstraints(strip_whitespace=True, max_length=254), AfterValidator(validate_email)]
    meta: dict = Field(default_factory=dict)


class FeedbackReceipt(Schema):
    id: str
    created_at: str
    saved: Literal[True] = True
