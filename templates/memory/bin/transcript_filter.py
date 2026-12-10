"""Default-on privacy policy. This is a fresh generic implementation.

Only visible message text is considered. Tools, reasoning, automated prompts,
and unknown shapes are excluded. Heuristics cannot detect every private topic.
Use explicit project roots and exclusions as the primary scope boundary.
"""
from fnmatch import fnmatch
from pathlib import Path
import re

from reader_contract import Admitted, Excluded

PRIVATE = re.compile(
    r"\b(?:my|your|our)\s+(?:\w+\s+)?(?:health|doctor|therapist|family|parents|wife|husband|"
    r"children|bank|salary|medication|vacation)\b|"
    r"\b(?:ma|mon|mes|votre|notre)\s+(?:\w+\s+)?(?:santé|médecin|famille|parents|"
    r"femme|mari|enfants|banque|salaire|traitement|vacances)\b|"
    r"\b(?:symptoms?|diagnosis|prescription|douleur|ordonnance|kiné)\b", re.I)
PRIVATE_FOLDER = re.compile(r"(?:^|[-_ /])(?:private|personal|health|medical|family|finance|"
                            r"travel|perso|santé|famille)(?:$|[-_ /])", re.I)
INJECTED = re.compile(
    r"<(?:/?(?:system-reminder|task-notification|environment_context|user_instructions|"
    r"permissions|heartbeat|hook_prompt|local-command-\w+|command-\w+)|external_codex_apps_)"
    r"|^\s*(?:# AGENTS\.md|This session is being continued|\[Request interrupted)", re.I)
SECRET_RULES = (
    (r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(?:-----END [A-Z ]*PRIVATE KEY-----|$)", "[REDACTED]"),
    (r"\bsk-(?!learn\b)[\w-]{16,}|\bgh[pousr]_[\w]{20,}|\bgithub_pat_[\w]{20,}", "[REDACTED]"),
    (r"\b(?:AKIA|ASIA)[A-Z0-9]{16}\b|\bAIza[\w-]{30,}|\bxox[baprs]-[\w-]{10,}", "[REDACTED]"),
    (r"\beyJ[\w-]+\.eyJ[\w-]+\.[\w-]+", "[REDACTED]"),
    (r"(?i)\b(?:bearer|basic)\s+[\w./+=~-]+", "[REDACTED]"),
    (r"(?i)\b([a-z][\w+.-]*://)[^\s/:@]+:[^\s/@]+@", r"\1[REDACTED]@"),
    (r"(?im)^\s*(?:export\s+)?\w*(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL|CONNECTION_STRING)\w*\s*=.*$", "[REDACTED]"),
    # Match paired key quotes and consume escaped quotes inside the secret value.
    (r'''(?i)(?<!\w)(["']?)(?:password|passwd|secret|token|api[_ -]?key|accountkey|sig)\1\s*[:=]\s*'''
     r'''(?:"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'|[^;\n]+)''', "[REDACTED]"),
)


def redact_secrets(text):
    for pattern, replacement in SECRET_RULES:
        text = re.sub(pattern, replacement, text)
    return text


def clean_text(text, exclusions):
    patterns = [re.compile(p, re.I) for p in exclusions["text_patterns"]]
    paragraphs = re.split(r"\n\s*\n", text)
    return "\n\n".join(redact_secrets(p) for p in paragraphs
                       if not PRIVATE.search(p) and not any(pattern.search(p) for pattern in patterns)).strip()


def allowed_cwd(cwd, config, exclusions):
    if not isinstance(cwd, str) or not Path(cwd).is_absolute():
        return False
    path = Path(cwd).resolve()
    if any(fnmatch(str(path), p) for p in exclusions["path_globs"]):
        return False
    for selected in config["privacy"]["allowed_project_roots"]:
        root = Path(selected).expanduser().resolve()
        if not path.is_relative_to(root):
            continue
        try:
            written = Path(cwd).relative_to(root)
        except ValueError:
            continue
        # Ancestors such as macOS /private/var are infrastructure, not topics.
        if not PRIVATE_FOLDER.search(root.name + "/" + str(written)) and not PRIVATE_FOLDER.search(str(path.relative_to(root))):
            return True
    return False


def filter_record(record, provider, context, config, exclusions, source_ref):
    if not isinstance(record, dict):
        return Excluded("shape")
    if context.get("session_id") in exclusions["session_ids"]:
        return Excluded("session")
    if not allowed_cwd(context.get("cwd"), config, exclusions):
        return Excluded("scope")
    if provider == "claude":
        role = record.get("type")
        message = record.get("message")
        if role not in ("user", "assistant") or not isinstance(message, dict) or message.get("role") != role:
            return Excluded("metadata")
        if not allowed_cwd(record.get("cwd"), config, exclusions):
            return Excluded("scope")
        if any(record.get(k) for k in ("isMeta", "isSidechain", "isCompactSummary", "isVisibleInTranscriptOnly")):
            return Excluded("injected")
        content = message.get("content")
        author = "human" if record.get("entrypoint") in ("cli", "claude-desktop") else "unknown"
        text_types = {"text"}
    else:
        if record.get("type") != "response_item":
            return Excluded("metadata")
        message = record.get("payload")
        if not isinstance(message, dict) or message.get("type") != "message":
            return Excluded("metadata")
        role, content = message.get("role"), message.get("content")
        interactive = context.get("originator") in {"codex-tui", "codex_cli_rs", "codex_vscode", "Codex Desktop", "codex_work_desktop"}
        author = "human" if interactive and context.get("source") in ("cli", "vscode") else "unknown"
        text_types = {"input_text", "output_text", "text"}
    if role not in ("user", "assistant"):
        return Excluded("role")
    if isinstance(content, list):
        parts = [b.get("text") for b in content if isinstance(b, dict) and b.get("type") in text_types]
        if not all(isinstance(p, str) for p in parts):
            return Excluded("shape")
        content = "\n\n".join(parts)
    if not isinstance(content, str) or not content.strip():
        return Excluded("no_text")
    # A mixed injected turn is dropped whole. No injected spans become human evidence.
    if role == "user" and INJECTED.search(content):
        return Excluded("injected")
    text = clean_text(content, exclusions)
    timestamp = record.get("timestamp")
    if not text or not isinstance(timestamp, str) or not re.match(r"^\d{4}-\d{2}-\d{2}T", timestamp):
        return Excluded("no_text_or_date")
    return Admitted(text, role, "assistant" if role == "assistant" else author, source_ref, timestamp[:10])
