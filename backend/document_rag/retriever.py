import math
from collections import Counter
from heapq import nlargest

from backend.core.schemas import DocRef
from .indexer import DocumentStore, terms
from .viewer import resolve_ref_anchor


class DocumentRetriever:
    def __init__(self, store: DocumentStore):
        self.store = store

    def get_meeting_overview(self, meeting_code: str) -> list[dict]:
        return [{k: info[k] for k in ("doc_id", "filename", "summary", "keywords")}
                for info in self.store.list_documents(meeting_code)]

    def enrich_ref(self, meeting_code: str, ref: DocRef) -> DocRef:
        document = self.store.get_meeting_document(meeting_code, ref.doc_id)
        anchor = resolve_ref_anchor(document, ref.chunk_id, ref.excerpt)
        return ref.model_copy(update=anchor)

    def search(self, meeting_code: str, query: str, top_k: int = 3) -> list[DocRef]:
        query_terms = set(terms(query))
        if not query_terms or top_k < 1:
            return []
        candidates = []
        frequency = Counter()
        count = total_length = 0
        for doc in self.store.for_meeting(meeting_code):
            for chunk, counts, length in zip(doc.chunks, doc.term_counts, doc.term_lengths, strict=True):
                count += 1
                total_length += length
                matches = {t: counts[t] for t in query_terms if t in counts}
                if matches:
                    frequency.update(matches.keys())
                    candidates.append((doc.info.doc_id, chunk, length, matches))
        if not candidates:
            return []
        avg = total_length / count

        def score(candidate):
            _, _, length, matches = candidate
            norm = 1.2 * (0.25 + 0.75 * length / avg)
            return sum(math.log1p((count - frequency[t] + 0.5) / (frequency[t] + 0.5))
                       * tf * 2.2 / (tf + norm) for t, tf in matches.items())

        results = []
        for doc_id, chunk, _, _ in nlargest(top_k, candidates, key=score):
            ref = DocRef(doc_id=doc_id, filename=chunk.filename, chunk_id=chunk.chunk_id,
                         excerpt=chunk.text)
            results.append(self.enrich_ref(meeting_code, ref))
        return results
