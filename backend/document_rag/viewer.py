"""Build read-only meeting documents and locate citations in their canonical text."""
import re

from backend.core.schemas import DocumentChunkRange, DocumentView
from backend.control_service.meeting_code import split_round
from .indexer import Document, TOKEN
from .parser import line_number


def build_document_view(doc: Document) -> DocumentView:
    info = doc.info
    preview = doc.preview.copy()
    if doc.meeting_code:
        code, round_id = split_round(doc.meeting_code)
        preview["original_url"] = f"/api/meetings/{code}/documents/{info.doc_id}/original?round_id={round_id}"
    return DocumentView(
        doc_id=info.doc_id, filename=info.filename, size_bytes=info.size_bytes,
        file_type=doc.file_type, summary=info.summary, keywords=info.keywords,
        full_text=doc.full_text, lines=doc.lines, line_count=len(doc.lines),
        chunks=[DocumentChunkRange.model_validate(chunk, from_attributes=True) for chunk in doc.chunks],
        csv_headers=doc.csv_rows[0] if doc.csv_rows else None, csv_rows=doc.csv_rows,
        csv_display_rows=doc.csv_display_rows, preview=preview,
    )


def _tokens(text: str):
    """Keep code-point spans, including overlapping Chinese word pairs."""
    for match in TOKEN.finditer(text):
        word = match[0]
        if "\u3400" <= word[0] <= "\u9fff" and len(word) > 1:
            for i in range(len(word) - 1):
                yield word[i:i + 2], match.start() + i, match.start() + i + 2
        else:
            end = match.end()
            if word.isdigit() and text[end:end + 1] in ("%", "％"):
                end += 1
            yield word.casefold(), match.start(), end


def _clause_span(doc: Document, start: int, end: int, excerpt: str) -> tuple[int, int] | None:
    # Retain distinctive words; an article/preposition by itself isn't evidence of a match.
    stopwords = {"a", "an", "and", "at", "by", "for", "in", "is", "of", "on", "or", "the", "to", "with"}
    wanted = {t for t, _, _ in _tokens(excerpt) if t not in stopwords}
    if not wanted:
        return None
    # Keeping only the latest hit per word excludes needless repetitions at
    # either end, even when several similar clauses share one physical line.
    last_hits = {}
    best_score = (0, 0)
    best_span = None
    for i in range(line_number(doc.lines, start) - 1, line_number(doc.lines, end - 1)):
        line = doc.lines[i]
        lo = max(start, line.start_offset)
        hi = min(end, line.end_offset)
        for token, left, right in _tokens(doc.full_text[lo:hi]):
            if token not in wanted:
                continue
            last_hits.pop(token, None)
            last_hits[token] = i, lo + left
            end_hit = lo + right
            coverage = 0
            for word, (line_index, first_hit) in reversed(last_hits.items()):
                if i - line_index > 2:
                    break
                coverage += len(word)
                width = end_hit - first_hit
                # Reward distinct matching terms and discount intervening unrelated prose.
                score = (coverage * coverage / (width + coverage), -width)
                if score > best_score:
                    best_score = score
                    best_span = first_hit, end_hit
    return best_span


def resolve_ref_anchor(doc: Document, chunk_id: str, excerpt: str) -> dict:
    """Offsets are half-open Unicode code-point ranges in doc.full_text."""
    if not doc.chunks:
        return dict(start_line=None, end_line=None, start_offset=None, end_offset=None, matched_text=None)

    chunk = next((part for part in doc.chunks if part.chunk_id == chunk_id), None)
    lo, hi = (chunk.start_offset, chunk.end_offset) if chunk else (0, len(doc.full_text))
    text = doc.full_text
    span = None
    if excerpt.strip():
        pos = text.find(excerpt, lo, hi)
        if pos >= 0:
            span = pos, pos + len(excerpt)
        else:
            pattern = r"\s+".join(re.escape(word) for word in excerpt.split())
            match = re.compile(pattern).search(text, lo, hi)
            span = match.span() if match else _clause_span(doc, lo, hi, excerpt)

    if span:
        start, end = span
        matched = text[start:min(end, start + 1000)]
    else:
        fallback = chunk or doc.chunks[0]
        start, end = fallback.start_offset, fallback.end_offset
        matched = fallback.text.split("\n", 1)[0].rstrip()

    return dict(start_line=line_number(doc.lines, start), end_line=line_number(doc.lines, end - 1),
                start_offset=start, end_offset=end, matched_text=matched)
