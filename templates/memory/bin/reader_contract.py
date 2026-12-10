"""Only filtered text with qualified authorship may reach a model."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Admitted:
    text: str
    role: str
    author: str  # human, assistant, unknown; never infer learning from a role alone.
    source_ref: str
    date: str


@dataclass(frozen=True)
class Excluded:
    reason: str  # Fixed diagnostic; no raw text or private path.
