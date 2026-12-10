# Synthetic knowledge example

This directory stays in the application checkout. To explore the example, use a temporary learning workspace. The regular installer seeds the empty templates in `templates/learning/knowledge/`.

## One worked example

Everything here is synthetic. Dates and comments illustrate storage; they record
no real conversation, user knowledge, or learning evidence.
The tree contains one domain and one topic. There is no course folder.
A course is a path through these topics.

`sources/synthetic-retry-request/` shows all five parts:

1. `meta.json`, `versions/`, and the quoted `claims` records preserve the raw source.
2. `annotations.json` stores a passage highlight with `TextQuoteSelector`
   (`exact`, `prefix`, `suffix`) and the original and cleaned comment together.
3. The `notes` array in `claims.json` holds an `evolution` connection. Its
   `passages` pin both ends to exact source versions. The supporting source is
   ingested in `sources/synthetic-retry-result/`; its claim supplies the other endpoint.
4. `page/document.json` records the synthetic discussion's addition beyond the source.
   The general addition also appears, dated, in `topics/idempotent-retries/document.json`.
   The example first appears on 2026-01-02 and returns on 2026-01-03, so the concept qualifies.
5. `meta.json` names one `homeTopicId`: `idempotent-retries`. Cross-links do not add another home.

The example source page is short and conversation-based. It does not retell the
source. A full summary requires an explicit request. The concept has one stable
ID; later additions create new revisions of that same home.

The Sources reader can load the two example source folders from a temporary workspace. The bundled documents have manifests in `topics/idempotent-retries/` and `sources/synthetic-retry-request/page/`. The demo test installs these fixtures explicitly.
