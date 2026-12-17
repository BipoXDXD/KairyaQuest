#!/usr/bin/env python3
"""Utilitários compartilhados para os scripts de mídia do KairyaQuest."""

from __future__ import annotations

import base64
import hashlib
import json
import math
import mimetypes
import os
import re
import subprocess
import tempfile
import threading
import urllib.error
import urllib.parse
import urllib.request
from collections.abc import Iterator
from contextlib import contextmanager, suppress
from contextvars import ContextVar
from datetime import UTC, datetime
from pathlib import Path
from typing import IO, Any

DEFAULT_BUDGET_CAP_USD = 12.0
CHUNK_SIZE_BYTES = 65_536

AI_STUDIO_ALLOWED_HOSTS: tuple[str, ...] = ("generativelanguage.googleapis.com",)
VERTEX_ALLOWED_HOSTS: tuple[str, ...] = (
    "*aiplatform.googleapis.com",
    "storage.googleapis.com",
)
DEFAULT_ALLOWED_HOSTS: tuple[str, ...] = (
    "generativelanguage.googleapis.com",
    "*aiplatform.googleapis.com",
)

_PROJECT_RE = re.compile(r"^[a-z][a-z0-9-]{4,29}$")
_LOCATION_RE = re.compile(r"^[a-z]+-[a-z]+[0-9]+$")
_GCS_BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9._-]{1,61}[a-z0-9]$")
_HOSTNAME_RE = re.compile(r"^[a-z0-9.-]+$")
_MODEL_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_DURATION_RE = re.compile(r"^\s*([0-9]+(?:\.[0-9]+)?)\s*(s|m|h)?\s*$", re.IGNORECASE)
_FILES_PATH_RE = re.compile(r"(?:^|/)(files/[^/?#]+)$")

_JSON_SECRET_RE = re.compile(
    r'(?i)("(?:x-goog-api-key|GEMINI_API_KEY|GOOGLE_CLOUD_ACCESS_TOKEN|authorization)"'
    r'\s*:\s*")([^"]+)(")'
)
_BEARER_RE = re.compile(r"(?i)\bBearer\s+[^\s\"',;]+")
_GOOG_KEY_HEADER_RE = re.compile(r"(?i)(x-goog-api-key\s*[:=]\s*)([^\s\"',;]+)")
_QUERY_KEY_RE = re.compile(r"([?&](?:key|api_key)=)([^&\s\"']+)", re.IGNORECASE)
_AIZA_RE = re.compile(r"AIza[0-9A-Za-z_-]{10,}")
_YA29_RE = re.compile(r"ya29\.[0-9A-Za-z._-]+")
_ENV_SECRET_RE = re.compile(
    r"(?i)\b(GEMINI_API_KEY|GOOGLE_CLOUD_ACCESS_TOKEN)(\s*=\s*)([^\s\"',;]+)"
)
_SENSITIVE_REDIRECT_HEADERS = frozenset({"authorization", "x-goog-api-key", "cookie"})

_MANIFEST_LOCKS_GUARD = threading.Lock()
_MANIFEST_LOCKS: dict[Path, threading.Lock] = {}
_IN_FLIGHT_SPEND_USD: dict[Path, float] = {}
_SUPPRESS_STDOUT: ContextVar[bool] = ContextVar("media_suppress_stdout", default=False)


class BudgetExceededError(RuntimeError):
    """Indica que o custo estimado excede o teto configurado."""


def _get_manifest_lock(manifest_path: Path) -> threading.Lock:
    """Retorna lock exclusivo associado ao caminho resolvido do manifesto."""
    resolved = manifest_path.resolve()
    with _MANIFEST_LOCKS_GUARD:
        lock = _MANIFEST_LOCKS.get(resolved)
        if lock is None:
            lock = threading.Lock()
            _MANIFEST_LOCKS[resolved] = lock
        return lock


@contextmanager
def manifest_lock(manifest_path: Path) -> Iterator[None]:
    """Adquire lock exclusivo por caminho resolvido do manifesto."""
    lock = _get_manifest_lock(manifest_path)
    with lock:
        yield


def validate_budget_cap(value: float, label: str = "budget_cap") -> float:
    """Valida que o teto de orçamento é um número finito estritamente positivo."""
    if (
        isinstance(value, bool)
        or not isinstance(value, int | float)
        or not math.isfinite(value)
        or value <= 0
    ):
        raise ValueError(
            f"{label} inválido ({value!r}): esperado número finito maior que zero."
        )
    return float(value)


def validate_poll_interval(value: float, label: str = "poll_interval") -> float:
    """Valida que o intervalo de polling é um número finito não-negativo."""
    if (
        isinstance(value, bool)
        or not isinstance(value, int | float)
        or not math.isfinite(value)
        or value < 0
    ):
        raise ValueError(f"{label} inválido ({value!r}): esperado número finito >= 0.")
    return float(value)


def _reject_non_finite_constant(constant: str) -> Any:
    """Rejeita constantes não finitas (NaN, Infinity, -Infinity) no parser JSON."""
    raise ValueError(f"Constante JSON não finita não permitida: {constant!r}.")


def loads_strict_json(text: str, label: str) -> Any:
    """Desserializa JSON rejeitando NaN, Infinity e -Infinity."""
    try:
        return json.loads(text, parse_constant=_reject_non_finite_constant)
    except json.JSONDecodeError as exc:
        raise ValueError(f"JSON inválido em {label}: {exc}") from exc


def validate_model_name(model: str) -> str:
    """Valida nome de modelo contra path traversal e injeção de URL."""
    if (
        not isinstance(model, str)
        or ".." in model
        or not _MODEL_NAME_RE.fullmatch(model)
    ):
        raise ValueError(
            f"Nome de modelo inválido {model!r}: esperado "
            "^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ sem '/', '..', '?' ou '#'."
        )
    return model


def validate_resource_name(name: str, prefix: str) -> str:
    """Valida nome de recurso da API (ex.: 'files/<id>' ou 'batches/<id>')."""
    if not isinstance(prefix, str) or not prefix.endswith("/"):
        raise ValueError(f"Prefixo de recurso inválido: {prefix!r}.")
    if not isinstance(name, str):
        raise ValueError(f"Nome de recurso inválido para {prefix!r}: esperado string.")
    cleaned = name.strip()
    if not cleaned.startswith(prefix):
        raise ValueError(
            f"Nome de recurso inválido {name!r}: esperado prefixo {prefix!r}."
        )
    remainder = cleaned[len(prefix) :]
    if (
        not remainder
        or remainder.endswith("/")
        or "://" in cleaned
        or ".." in cleaned
        or any(
            ord(ch) < 32 or ord(ch) == 127 or ch.isspace() or ch in ("?", "#")
            for ch in cleaned
        )
    ):
        raise ValueError(f"Nome de recurso inválido para {prefix!r}: {name!r}.")
    segments = remainder.split("/")
    if any(not seg or seg in (".", "..") for seg in segments):
        raise ValueError(f"Nome de recurso inválido para {prefix!r}: {name!r}.")
    return cleaned


def safe_cli_path(path: Path) -> str:
    """Retorna caminho absoluto resolvido para evitar flag/protocol injection em CLI."""
    text = str(path.resolve())
    if not text.startswith("/"):
        raise ValueError(f"Caminho CLI inválido (esperado absoluto): {text!r}.")
    return text


def resolve_cli_output_path(payload: dict[str, Any], expected_out: Path) -> Path:
    """Aceita payload['path'] apenas se resolver para expected_out."""
    raw = payload.get("path")
    if isinstance(raw, str) and raw.strip():
        candidate = Path(raw.strip())
        if candidate.resolve() == expected_out.resolve():
            return expected_out
    return expected_out


@contextmanager
def suppress_stdout_output() -> Iterator[None]:
    """Suprime stdout de scripts filhos quando orquestrados em lote."""
    token = _SUPPRESS_STDOUT.set(True)
    try:
        yield
    finally:
        _SUPPRESS_STDOUT.reset(token)


def is_stdout_suppressed() -> bool:
    """Indica se o script deve omitir impressão de JSON em stdout."""
    return _SUPPRESS_STDOUT.get()


def repo_relative(path: Path) -> str:
    """Converte caminho para relativo ao cwd sem vazar diretórios pessoais."""
    resolved = path.resolve()
    cwd = Path.cwd().resolve()
    try:
        return resolved.relative_to(cwd).as_posix()
    except ValueError:
        if path.is_absolute() or ".." in path.parts:
            return path.name or resolved.name
        return path.as_posix()


def sha256_file(path: Path) -> str:
    """Calcula SHA-256 em hex lowercase lendo o arquivo em blocos de 64 KiB."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        while chunk := handle.read(CHUNK_SIZE_BYTES):
            digest.update(chunk)
    return digest.hexdigest()


def load_manifest(
    path: Path,
    default_budget_cap_usd: float = DEFAULT_BUDGET_CAP_USD,
) -> dict[str, Any]:
    """Lê manifesto existente ou inicializa estrutura padrão."""
    validated_cap = validate_budget_cap(
        default_budget_cap_usd,
        "default_budget_cap_usd",
    )
    if not path.exists():
        return {
            "schema_version": 1,
            "budget": {
                "target_usd": 2.60,
                "approved_max_usd": 15.00,
                "hard_stop_usd": validated_cap,
            },
            "calls": [],
            "assets": {},
            "totals": {"estimated_cost_usd": 0.0, "call_count": 0},
        }
    data = loads_strict_json(
        path.read_text(encoding="utf-8"),
        f"manifesto {path.name}",
    )
    if not isinstance(data, dict):
        raise ValueError(f"Manifesto inválido (esperado objeto JSON): {path.name}")
    return data


def current_spend_usd(manifest: dict[str, Any]) -> float:
    """Soma o custo acumulado registrado no manifesto validando cada entrada."""
    calls = manifest.get("calls", [])
    if not isinstance(calls, list):
        raise ValueError("Campo 'calls' do manifesto precisa ser lista.")
    total = 0.0
    for idx, entry in enumerate(calls):
        if not isinstance(entry, dict):
            raise ValueError(
                f"Entrada #{idx} em 'calls' do manifesto precisa ser objeto JSON."
            )
        val = entry.get("estimated_cost_usd", 0.0)
        if (
            isinstance(val, bool)
            or not isinstance(val, int | float)
            or not math.isfinite(val)
            or val < 0
        ):
            raise ValueError(
                f"Valor inválido em calls[{idx}].estimated_cost_usd ({val!r}): "
                "esperado número finito >= 0."
            )
        total += float(val)
    return round(total, 6)


@contextmanager
def check_and_reserve_budget(
    manifest_path: Path | None,
    estimated_cost_usd: float,
    budget_cap_usd: float,
    *,
    dry_run: bool = False,
) -> Iterator[dict[str, Any] | None]:
    """Valida e reserva orçamento sob lock de manifesto para evitar TOCTOU."""
    cap = validate_budget_cap(budget_cap_usd, "budget_cap")
    if (
        isinstance(estimated_cost_usd, bool)
        or not isinstance(estimated_cost_usd, int | float)
        or not math.isfinite(estimated_cost_usd)
        or estimated_cost_usd < 0
    ):
        raise ValueError(
            f"Custo estimado inválido ({estimated_cost_usd!r}): esperado finito >= 0."
        )
    cost = round(float(estimated_cost_usd), 6)

    if manifest_path is None:
        yield None
        return

    if dry_run:
        yield load_manifest(manifest_path, default_budget_cap_usd=cap)
        return

    resolved = manifest_path.resolve()
    lock = _get_manifest_lock(manifest_path)
    with lock:
        manifest = load_manifest(manifest_path, default_budget_cap_usd=cap)
        spent = current_spend_usd(manifest)
        in_flight = _IN_FLIGHT_SPEND_USD.get(resolved, 0.0)
        projected = round(spent + in_flight + cost, 6)
        if projected > cap:
            raise BudgetExceededError(
                f"BLOQUEADO: acumulado ${spent:.4f}"
                + (f" (+ em andamento ${in_flight:.4f})" if in_flight > 0 else "")
                + f" + estimado ${cost:.4f} ultrapassa teto de ${cap:.2f}. "
                "Acione @coordinator."
            )
        _IN_FLIGHT_SPEND_USD[resolved] = round(in_flight + cost, 6)

    try:
        yield manifest
    finally:
        with lock:
            remaining = round(_IN_FLIGHT_SPEND_USD.get(resolved, 0.0) - cost, 6)
            if remaining <= 0:
                _IN_FLIGHT_SPEND_USD.pop(resolved, None)
            else:
                _IN_FLIGHT_SPEND_USD[resolved] = remaining


def append_manifest(
    manifest_path: Path,
    manifest: dict[str, Any],
    call_record: dict[str, Any],
) -> None:
    """Atualiza e persiste o manifesto de forma atômica e segura entre threads."""
    lock = _get_manifest_lock(manifest_path)
    record_to_store = dict(call_record)
    err_val = record_to_store.get("error")
    if isinstance(err_val, str):
        record_to_store["error"] = sanitize_secret_text(err_val)

    with lock:
        if manifest_path.exists():
            disk_manifest = load_manifest(manifest_path)
            disk_calls = disk_manifest.get("calls")
            mem_calls = manifest.get("calls")
            if isinstance(disk_calls, list) and (
                not isinstance(mem_calls, list) or len(disk_calls) >= len(mem_calls)
            ):
                manifest["calls"] = list(disk_calls)

        calls = manifest.setdefault("calls", [])
        if not isinstance(calls, list):
            raise ValueError("Campo 'calls' do manifesto precisa ser lista.")
        calls.append(record_to_store)
        manifest["totals"] = {
            "estimated_cost_usd": current_spend_usd(manifest),
            "call_count": len(calls),
            "updated_at": datetime.now(UTC).isoformat(),
        }
        manifest_path.parent.mkdir(parents=True, exist_ok=True)
        tmp_name: str | None = None
        try:
            with tempfile.NamedTemporaryFile(
                dir=manifest_path.parent,
                prefix=f".{manifest_path.name}.",
                suffix=".tmp",
                delete=False,
                mode="w",
                encoding="utf-8",
            ) as tmp_file:
                tmp_name = tmp_file.name
                tmp_file.write(
                    json.dumps(manifest, indent=2, ensure_ascii=False) + "\n"
                )
            os.replace(tmp_name, manifest_path)
        except BaseException:
            if tmp_name is not None:
                with suppress(OSError):
                    os.unlink(tmp_name)
            raise


def sanitize_secret_text(text: str) -> str:
    """Redige tokens e chaves de API antes de gravar logs, erros ou manifestos."""
    sanitized = _JSON_SECRET_RE.sub(r"\1[REDACTED]\3", text)
    sanitized = _BEARER_RE.sub("Bearer [REDACTED]", sanitized)
    sanitized = _GOOG_KEY_HEADER_RE.sub(r"\1[REDACTED]", sanitized)
    sanitized = _QUERY_KEY_RE.sub(r"\1[REDACTED]", sanitized)
    sanitized = _AIZA_RE.sub("[REDACTED_API_KEY]", sanitized)
    sanitized = _YA29_RE.sub("[REDACTED_ACCESS_TOKEN]", sanitized)
    sanitized = _ENV_SECRET_RE.sub(r"\1\2[REDACTED]", sanitized)
    return sanitized


def validate_gcs_uri(uri: str) -> str:
    """Valida URI no formato gs://<bucket>/<prefix> sem espaços, query ou traversal."""
    if not isinstance(uri, str) or not uri.startswith("gs://"):
        raise ValueError("URI GCS inválida: esperado prefixo 'gs://'.")
    if any(
        ord(ch) < 32 or ord(ch) == 127 or ch.isspace() or ch in ("?", "#") for ch in uri
    ):
        raise ValueError(
            "URI GCS inválida: não pode conter espaços, '?', '#' ou caracteres "
            "de controle."
        )
    rest = uri[len("gs://") :]
    if "/" not in rest:
        raise ValueError("URI GCS inválida: esperado 'gs://<bucket>/<prefix>'.")
    if ".." in rest:
        raise ValueError("URI GCS inválida: traversal '..' não é permitido.")
    bucket, prefix = rest.split("/", 1)
    if not _GCS_BUCKET_RE.fullmatch(bucket):
        raise ValueError(f"Bucket GCS inválido na URI: {bucket!r}.")
    if not prefix:
        raise ValueError("URI GCS inválida: prefixo/objeto não pode ser vazio.")
    return uri


def _host_matches(hostname: str, pattern: str) -> bool:
    """Verifica se hostname casa com host exato ou padrão com curinga."""
    normalized = pattern.lower()
    if normalized.startswith("*."):
        suffix = normalized[1:]
        return hostname.endswith(suffix) and len(hostname) > len(suffix)
    if normalized.startswith("*"):
        suffix = normalized[1:]
        if hostname == suffix or hostname.endswith(f".{suffix}"):
            return True
        if hostname.endswith(f"-{suffix}"):
            prefix = hostname[: -(len(suffix) + 1)]
            return bool(prefix) and "." not in prefix
        return False
    return hostname == normalized


def validate_https_url(url: str, allowed_hosts: tuple[str, ...]) -> str:
    """Valida URL HTTPS contra allowlist de hosts e porta 443 para prevenir SSRF."""
    if not url or any(ord(ch) < 32 or ord(ch) == 127 or ch.isspace() for ch in url):
        raise ValueError("URL inválida: vazia ou contendo caracteres proibidos.")
    if not allowed_hosts:
        raise ValueError("Lista de hosts permitidos não pode ser vazia.")
    parsed = urllib.parse.urlsplit(url)
    if parsed.scheme.lower() != "https":
        raise ValueError(f"Esquema não permitido (apenas https): {parsed.scheme!r}.")
    if parsed.username is not None or parsed.password is not None:
        raise ValueError("Credenciais embutidas na URL não são permitidas.")
    try:
        port = parsed.port
    except ValueError as exc:
        raise ValueError("Porta inválida na URL.") from exc
    if port not in (None, 443):
        raise ValueError(f"Porta não permitida na URL (apenas 443): {port}.")
    hostname = (parsed.hostname or "").lower()
    if not hostname or not _HOSTNAME_RE.fullmatch(hostname):
        raise ValueError("Host inválido na URL.")
    if not any(_host_matches(hostname, pattern) for pattern in allowed_hosts):
        raise ValueError(f"Host não permitido: {hostname!r}.")
    return url


def vertex_interactions_base_url(project: str, location: str) -> str:
    """Monta a URL base da Interactions API no Vertex AI validando projeto e região."""
    if not _PROJECT_RE.fullmatch(project):
        raise ValueError(
            "Projeto GCP inválido: esperado ^[a-z][a-z0-9-]{4,29}$ sem '/', '?' ou '#'."
        )
    if location != "global" and not _LOCATION_RE.fullmatch(location):
        raise ValueError(
            "Location Vertex inválida: esperado 'global' ou formato regional "
            "(ex.: 'us-central1')."
        )
    if location == "global":
        return (
            "https://aiplatform.googleapis.com/v1beta1/projects/"
            f"{project}/locations/global/interactions"
        )
    return (
        f"https://{location}-aiplatform.googleapis.com/v1beta1/projects/"
        f"{project}/locations/{location}/interactions"
    )


def resolve_vertex_access_token(timeout_s: float = 15.0) -> str:
    """Obtém token OAuth do Vertex AI via ambiente ou `gcloud`."""
    env_token = os.environ.get("GOOGLE_CLOUD_ACCESS_TOKEN", "").strip()
    if env_token:
        return env_token
    try:
        proc = subprocess.run(
            ["gcloud", "auth", "print-access-token"],
            capture_output=True,
            text=True,
            check=False,
            timeout=timeout_s,
        )
    except FileNotFoundError as exc:
        raise RuntimeError(
            "Falha ao obter token Vertex AI: comando 'gcloud' não encontrado e "
            "GOOGLE_CLOUD_ACCESS_TOKEN não definido."
        ) from exc
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            f"Timeout ({timeout_s:.1f}s) ao executar 'gcloud auth print-access-token'."
        ) from exc

    if proc.returncode != 0:
        detail = sanitize_secret_text(proc.stderr.strip() or proc.stdout.strip())
        raise RuntimeError(
            f"Falha ao obter token Vertex AI via gcloud ({proc.returncode}): {detail}"
        )
    token = proc.stdout.strip()
    if not token:
        raise RuntimeError("Token Vertex AI vazio retornado por gcloud.")
    return token


def resolve_gemini_api_key() -> str:
    """Lê GEMINI_API_KEY do ambiente sem expor valores em erros."""
    api_key = os.environ.get("GEMINI_API_KEY", "").strip()
    if not api_key:
        raise RuntimeError(
            "Variável de ambiente GEMINI_API_KEY não configurada ou vazia."
        )
    return api_key


def resolve_gcp_project(cli_project: str | None) -> str | None:
    """Resolve o ID do projeto GCP via CLI ou variáveis padrão de ambiente."""
    if cli_project and cli_project.strip():
        return cli_project.strip()
    for env_name in ("GOOGLE_CLOUD_PROJECT", "GCLOUD_PROJECT"):
        value = os.environ.get(env_name, "").strip()
        if value:
            return value
    return None


class _RestrictedRedirectHandler(urllib.request.HTTPRedirectHandler):
    """Impede redirects inseguros e remove credenciais em redirects cross-host."""

    def __init__(self, allowed_hosts: tuple[str, ...]) -> None:
        super().__init__()
        self._allowed_hosts = allowed_hosts

    def redirect_request(
        self,
        req: urllib.request.Request,
        fp: IO[bytes],
        code: int,
        msg: str,
        headers: Any,
        newurl: str,
    ) -> urllib.request.Request | None:
        target = urllib.parse.urljoin(req.full_url, newurl)
        try:
            validate_https_url(target, self._allowed_hosts)
        except ValueError as exc:
            raise urllib.error.URLError(f"Redirect bloqueado: {exc}") from exc
        new_req = super().redirect_request(req, fp, code, msg, headers, target)
        if new_req is None:
            return None
        orig_host = (urllib.parse.urlsplit(req.full_url).hostname or "").lower()
        new_host = (urllib.parse.urlsplit(target).hostname or "").lower()
        if new_host != orig_host:
            new_req.headers = {
                k: v
                for k, v in new_req.headers.items()
                if k.lower() not in _SENSITIVE_REDIRECT_HEADERS
            }
            new_req.unredirected_hdrs = {
                k: v
                for k, v in new_req.unredirected_hdrs.items()
                if k.lower() not in _SENSITIVE_REDIRECT_HEADERS
            }
        return new_req


def _build_safe_opener(allowed_hosts: tuple[str, ...]) -> urllib.request.OpenerDirector:
    """Constrói opener urllib com validação estrita de redirects."""
    return urllib.request.build_opener(_RestrictedRedirectHandler(allowed_hosts))


def http_json_request(
    method: str,
    url: str,
    headers: dict[str, str],
    body: dict[str, Any] | None = None,
    timeout_s: float = 120.0,
    *,
    allowed_hosts: tuple[str, ...] | None = None,
) -> dict[str, Any]:
    """Executa requisição HTTP JSON com validação de host e erros sanitizados."""
    effective_hosts = allowed_hosts or DEFAULT_ALLOWED_HOSTS
    validate_https_url(url, effective_hosts)
    origin_host = (urllib.parse.urlsplit(url).hostname or "").lower()

    req_headers = dict(headers)
    data: bytes | None = None
    if body is not None:
        data = json.dumps(body, ensure_ascii=False).encode("utf-8")
        if not any(k.lower() == "content-type" for k in req_headers):
            req_headers["Content-Type"] = "application/json"

    req = urllib.request.Request(
        url=url,
        data=data,
        headers=req_headers,
        method=method.upper(),
    )
    opener = _build_safe_opener((origin_host,))
    try:
        with opener.open(req, timeout=timeout_s) as resp:
            raw_bytes = resp.read()
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read(1024).decode("utf-8", errors="replace")
        except OSError:
            err_body = str(exc.reason)
        safe_url = sanitize_secret_text(url)
        safe_detail = sanitize_secret_text(err_body.strip() or str(exc.reason))
        raise RuntimeError(
            f"Erro HTTP {exc.code} em {safe_url}: {safe_detail[:600]}"
        ) from exc
    except urllib.error.URLError as exc:
        safe_url = sanitize_secret_text(url)
        safe_reason = sanitize_secret_text(str(exc.reason))
        raise RuntimeError(f"Erro de rede em {safe_url}: {safe_reason}") from exc

    raw_text = raw_bytes.decode("utf-8", errors="replace").strip()
    if not raw_text:
        return {}
    try:
        parsed = json.loads(raw_text)
    except json.JSONDecodeError as exc:
        safe_snippet = sanitize_secret_text(raw_text[:300])
        raise RuntimeError(f"Resposta HTTP não-JSON: {safe_snippet}") from exc
    if not isinstance(parsed, dict):
        raise RuntimeError("Resposta HTTP JSON inválida: esperado objeto.")
    return parsed


def http_download_bytes(
    url: str,
    headers: dict[str, str],
    allowed_hosts: tuple[str, ...],
    timeout_s: float = 180.0,
) -> bytes:
    """Baixa conteúdo binário validando HTTPS, allowlist e redirects seguros."""
    validate_https_url(url, allowed_hosts)
    req = urllib.request.Request(url=url, headers=dict(headers), method="GET")
    opener = _build_safe_opener(allowed_hosts)
    try:
        with opener.open(req, timeout=timeout_s) as resp:
            payload: bytes = resp.read()
            return payload
    except urllib.error.HTTPError as exc:
        err_body = ""
        try:
            err_body = exc.read(1024).decode("utf-8", errors="replace")
        except OSError:
            err_body = str(exc.reason)
        safe_url = sanitize_secret_text(url)
        safe_detail = sanitize_secret_text(err_body.strip() or str(exc.reason))
        raise RuntimeError(
            f"Erro HTTP {exc.code} ao baixar {safe_url}: {safe_detail[:600]}"
        ) from exc
    except urllib.error.URLError as exc:
        safe_url = sanitize_secret_text(url)
        safe_reason = sanitize_secret_text(str(exc.reason))
        raise RuntimeError(f"Erro de rede ao baixar {safe_url}: {safe_reason}") from exc


def parse_duration_seconds(value: str) -> float:
    """Converte duração textual ('30s', '15m', '1h') para segundos positivos finitos."""
    match = _DURATION_RE.fullmatch(value)
    if match is None:
        raise ValueError(
            f"Duração inválida {value!r}: use formato como '30s', '15m' ou '1h'."
        )
    amount = float(match.group(1))
    unit = (match.group(2) or "s").lower()
    multiplier = {"s": 1.0, "m": 60.0, "h": 3600.0}[unit]
    seconds = amount * multiplier
    if not math.isfinite(seconds) or seconds <= 0:
        raise ValueError("Duração deve ser um número finito maior que zero.")
    return seconds


def _normalize_uploaded_file_name(raw_uri: str) -> str:
    """Normaliza saída da Files API ('files/<id>', '<id>' ou HTTPS) em 'files/<id>'."""
    cleaned = raw_uri.strip()
    if not cleaned:
        raise RuntimeError("URI vazia retornada em files upload.")
    if cleaned.startswith("https://"):
        try:
            validate_https_url(cleaned, AI_STUDIO_ALLOWED_HOSTS)
        except ValueError as exc:
            raise RuntimeError(
                f"URL inesperada em files upload: {sanitize_secret_text(str(exc))}"
            ) from exc
        parsed = urllib.parse.urlsplit(cleaned)
        match = _FILES_PATH_RE.search(parsed.path)
        if match is None:
            raise RuntimeError("URL de files upload sem segmento 'files/<id>' válido.")
        candidate = match.group(1)
    elif "://" in cleaned:
        raise RuntimeError(
            f"Esquema de URI não suportado em files upload: "
            f"{sanitize_secret_text(cleaned[:200])}"
        )
    elif cleaned.startswith("files/"):
        candidate = cleaned
    else:
        candidate = f"files/{cleaned}"
    try:
        return validate_resource_name(candidate, "files/")
    except ValueError as exc:
        raise RuntimeError(
            f"Recurso inválido retornado em files upload: {exc}"
        ) from exc


def upload_file_uri(local_path: Path, timeout_s: float = 300.0) -> str:
    """Envia mídia pela Files API via CLI `gemini-api` e aguarda status ACTIVE."""
    safe_path = safe_cli_path(local_path)
    try:
        proc = subprocess.run(
            ["gemini-api", "files", "upload", safe_path, "--wait", "-o", "json"],
            capture_output=True,
            text=True,
            check=False,
            timeout=timeout_s,
        )
    except subprocess.TimeoutExpired as exc:
        raise RuntimeError(
            f"Timeout ({timeout_s:.1f}s) no files upload de {local_path.name}."
        ) from exc
    if proc.returncode != 0:
        detail = sanitize_secret_text(proc.stderr.strip() or proc.stdout.strip())
        raise RuntimeError(f"Falha no files upload de {local_path.name}: {detail}")
    raw = proc.stdout.strip()
    try:
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            uri = parsed.get("name") or parsed.get("uri") or parsed.get("id")
            if isinstance(uri, str) and uri.strip():
                return _normalize_uploaded_file_name(uri)
    except json.JSONDecodeError:
        pass
    if raw.startswith("files/") or raw.startswith("https://"):
        return _normalize_uploaded_file_name(raw)
    raise RuntimeError(
        f"Resposta inesperada em files upload: {sanitize_secret_text(raw[:300])}"
    )


def save_vertex_output_to_path(
    output: dict[str, Any],
    out_path: Path,
    headers: dict[str, str],
    allowed_hosts: tuple[str, ...],
    timeout_s: float = 300.0,
) -> Path:
    """Salva saída do Vertex AI (gs://, https:// ou base64) diretamente em out_path."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    uri = output.get("uri")
    if isinstance(uri, str) and uri:
        if uri.startswith("gs://"):
            try:
                validate_gcs_uri(uri)
            except ValueError as exc:
                raise RuntimeError(str(exc)) from exc
            safe_out = safe_cli_path(out_path)
            try:
                proc = subprocess.run(
                    ["gcloud", "storage", "cp", "--", uri, safe_out],
                    capture_output=True,
                    text=True,
                    check=False,
                    timeout=timeout_s,
                )
            except FileNotFoundError as exc:
                raise RuntimeError(
                    "Comando 'gcloud' não encontrado para baixar saída GCS."
                ) from exc
            except subprocess.TimeoutExpired as exc:
                raise RuntimeError(
                    f"Timeout ({timeout_s:.1f}s) ao baixar {uri} via gcloud storage cp."
                ) from exc
            if proc.returncode != 0:
                detail = sanitize_secret_text(
                    proc.stderr.strip() or proc.stdout.strip()
                )
                raise RuntimeError(
                    f"Falha ao baixar {uri} via gcloud storage cp: {detail}"
                )
            if not out_path.is_file():
                raise RuntimeError(
                    f"Download GCS concluído sem arquivo regular em {out_path.name}."
                )
            return out_path
        if uri.startswith("https://"):
            content = http_download_bytes(
                uri,
                headers=headers,
                allowed_hosts=allowed_hosts,
            )
            out_path.write_bytes(content)
            return out_path
        raise RuntimeError(
            f"Esquema de URI não suportado na saída Vertex AI: "
            f"{sanitize_secret_text(uri[:120])}"
        )

    data_b64 = output.get("data")
    if isinstance(data_b64, str) and data_b64:
        out_path.write_bytes(base64.b64decode(data_b64))
        return out_path

    raise RuntimeError("Saída Vertex AI sem 'uri' nem 'data' base64.")


def extract_json_payload(stdout: str, label: str) -> dict[str, Any]:
    """Extrai objeto JSON da saída de comandos CLI (suporta NDJSON de dry-run)."""
    text = stdout.strip()
    if not text:
        raise RuntimeError(f"Saída vazia de {label}.")
    try:
        parsed = json.loads(text)
    except json.JSONDecodeError:
        lines = [line.strip() for line in text.splitlines() if line.strip()]
        if not lines:
            raise RuntimeError(f"Saída vazia de {label}.") from None
        try:
            parsed = json.loads(lines[-1])
        except json.JSONDecodeError as exc:
            snippet = sanitize_secret_text(text[:400])
            raise RuntimeError(f"Saída não-JSON de {label}: {snippet}") from exc
    if not isinstance(parsed, dict):
        raise RuntimeError(f"JSON inesperado de {label}.")
    return parsed


def guess_mime_type(path: Path, default: str = "application/octet-stream") -> str:
    """Infere o MIME type pela extensão com suporte explícito a WebP/MP4."""
    suffix = path.suffix.lower()
    explicit = {
        ".png": "image/png",
        ".jpg": "image/jpeg",
        ".jpeg": "image/jpeg",
        ".webp": "image/webp",
        ".mp4": "video/mp4",
        ".mov": "video/quicktime",
        ".webm": "video/webm",
    }
    if suffix in explicit:
        return explicit[suffix]
    guessed, _ = mimetypes.guess_type(path.name)
    return guessed or default


def encode_file_base64(path: Path) -> str:
    """Codifica um arquivo local em string base64 ASCII."""
    return base64.b64encode(path.read_bytes()).decode("ascii")
