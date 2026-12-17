#!/usr/bin/env python3
"""Verificador de QA de mídia do KairyaQuest (WebP, MP4 Rec.709/LUFS e HyperFrames)."""

from __future__ import annotations

import argparse
import json
import math
import re
import shutil
import struct
import subprocess
import sys
from dataclasses import asdict, dataclass, field
from fractions import Fraction
from pathlib import Path
from typing import Any, Literal

DEFAULT_MAX_BYTES = 204_800
DEFAULT_MAX_WIDTH = 1600
DEFAULT_MAX_HEIGHT = 2400
DEFAULT_MIN_LUFS = -17.0
DEFAULT_MAX_LUFS = -13.5
DEFAULT_MAX_TP = -1.0
DEFAULT_HYPERFRAMES_VERSION = "0.10.43"
DEFAULT_TEMPLATES_DIR = Path("media-studio/templates")
MAX_FPS_DRIFT = 0.05
FFPROBE_TIMEOUT_S = 60
FFMPEG_TIMEOUT_S = 180
NPX_TIMEOUT_S = 180

FORBIDDEN_WEBP_CHUNKS: frozenset[bytes] = frozenset({b"EXIF", b"XMP ", b"ICCP"})
IMAGE_DATA_WEBP_CHUNKS: frozenset[bytes] = frozenset({b"VP8 ", b"VP8L", b"ANMF"})
VP8X_FORBIDDEN_FLAGS: tuple[tuple[int, str], ...] = (
    (0x20, "ICC"),
    (0x08, "EXIF"),
    (0x04, "XMP"),
)
IGNORED_DIR_NAMES: frozenset[str] = frozenset({".hyperframes", "node_modules"})

_LUFS_RE = re.compile(
    r"(?im)(?:^|\s)I:\s*([+-]?(?:\d+(?:\.\d+)?|inf|nan))\s*LUFS\b",
)
_TRUE_PEAK_SECTION_RE = re.compile(
    r"(?is)True\s+peak:\s*(.*?)(?:\n\s*\n|\Z)",
)
_PEAK_RE = re.compile(
    r"(?i)\bPeak:\s*([+-]?(?:\d+(?:\.\d+)?|inf|nan))\s*dB(?:FS|TP)\b",
)
_VERSION_RE = re.compile(r"^[0-9A-Za-z._-]+$")

CheckKind = Literal["webp", "video", "template"]


class TargetDiscoveryError(Exception):
    """Erro de uso ou ausência de arquivos-alvo (encerra com código 2)."""


def _display_path(path: Path) -> str:
    """Retorna caminho relativo ao diretório atual ou apenas o nome do arquivo."""
    try:
        rel = path.resolve().relative_to(Path.cwd().resolve())
    except ValueError, OSError:
        return path.name or "."
    return rel.as_posix()


def _json_safe_float(value: float | None) -> float | str | None:
    """Converte floats não finitos (inf/-inf/nan) em string para JSON RFC 8259."""
    if value is None:
        return None
    if math.isfinite(value):
        return value
    return str(value)


@dataclass(slots=True)
class CheckResult:
    """Resultado individual de validação de um ativo ou template."""

    kind: CheckKind
    path: str
    ok: bool
    errors: list[str] = field(default_factory=list)
    details: dict[str, Any] = field(default_factory=dict)


@dataclass(slots=True)
class WebPInfo:
    """Metadados estruturais extraídos do contêiner RIFF/WebP."""

    size_bytes: int
    width: int | None
    height: int | None
    chunks: list[str]
    forbidden_chunks: list[str]
    forbidden_flags: list[str]
    parse_errors: list[str]


def parse_webp_bytes(data: bytes) -> WebPInfo:
    """Faz parsing binário puro do contêiner RIFF/WebP sem ferramentas externas."""
    size_bytes = len(data)
    chunks: list[str] = []
    forbidden_chunks: list[str] = []
    forbidden_flags: list[str] = []
    parse_errors: list[str] = []

    if size_bytes < 12:
        parse_errors.append("Arquivo WebP inválido: cabeçalho RIFF incompleto.")
        return WebPInfo(
            size_bytes=size_bytes,
            width=None,
            height=None,
            chunks=chunks,
            forbidden_chunks=forbidden_chunks,
            forbidden_flags=forbidden_flags,
            parse_errors=parse_errors,
        )

    if data[0:4] != b"RIFF" or data[8:12] != b"WEBP":
        parse_errors.append("Assinatura RIFF/WEBP ausente ou inválida.")
        return WebPInfo(
            size_bytes=size_bytes,
            width=None,
            height=None,
            chunks=chunks,
            forbidden_chunks=forbidden_chunks,
            forbidden_flags=forbidden_flags,
            parse_errors=parse_errors,
        )

    riff_size = struct.unpack_from("<I", data, 4)[0]
    container_end = 8 + riff_size
    if riff_size < 4 or container_end > size_bytes:
        parse_errors.append(
            f"Arquivo WebP truncado: tamanho RIFF ({riff_size}) excede "
            f"os bytes disponíveis ({size_bytes})."
        )
        return WebPInfo(
            size_bytes=size_bytes,
            width=None,
            height=None,
            chunks=chunks,
            forbidden_chunks=forbidden_chunks,
            forbidden_flags=forbidden_flags,
            parse_errors=parse_errors,
        )
    if container_end < size_bytes:
        extra_bytes = size_bytes - container_end
        parse_errors.append(
            f"Arquivo WebP contém {extra_bytes} byte(s) excedente(s) após o "
            f"contêiner RIFF (esperado {container_end}, obtido {size_bytes})."
        )

    vp8x_dims: tuple[int, int] | None = None
    frame_dims: tuple[int, int] | None = None
    has_image_chunk = False

    offset = 12
    while offset < container_end:
        if offset + 8 > container_end:
            parse_errors.append(
                f"Cabeçalho de chunk RIFF truncado no deslocamento {offset}."
            )
            break

        fourcc = data[offset : offset + 4]
        chunk_size = struct.unpack_from("<I", data, offset + 4)[0]
        payload_start = offset + 8
        payload_end = payload_start + chunk_size

        if payload_end > container_end:
            fourcc_label = fourcc.decode("latin-1")
            parse_errors.append(
                f"Chunk '{fourcc_label}' truncado: esperado {chunk_size} bytes."
            )
            break

        fourcc_name = fourcc.decode("latin-1")
        chunks.append(fourcc_name)
        payload = data[payload_start:payload_end]

        if fourcc in IMAGE_DATA_WEBP_CHUNKS:
            has_image_chunk = True

        if fourcc in FORBIDDEN_WEBP_CHUNKS:
            forbidden_chunks.append(fourcc_name.strip())
        elif fourcc == b"VP8X":
            if len(payload) != 10:
                parse_errors.append(
                    f"Chunk VP8X inválido: esperado exatamente 10 bytes, "
                    f"obtido {len(payload)}."
                )
            else:
                flags = payload[0]
                for bit, label in VP8X_FORBIDDEN_FLAGS:
                    if flags & bit:
                        forbidden_flags.append(label)
                width = (payload[4] | (payload[5] << 8) | (payload[6] << 16)) + 1
                height = (payload[7] | (payload[8] << 8) | (payload[9] << 16)) + 1
                vp8x_dims = (width, height)
        elif fourcc == b"VP8 ":
            if len(payload) < 10:
                parse_errors.append("Chunk VP8 inválido: menos de 10 bytes.")
            elif (payload[0] & 0x01) != 0:
                parse_errors.append("Chunk VP8 não é um keyframe.")
            elif payload[3:6] != b"\x9d\x01\x2a":
                parse_errors.append("Start code VP8 inválido (esperado 9d 01 2a).")
            else:
                raw_w, raw_h = struct.unpack_from("<HH", payload, 6)
                frame_dims = (raw_w & 0x3FFF, raw_h & 0x3FFF)
        elif fourcc == b"VP8L":
            if len(payload) < 5:
                parse_errors.append("Chunk VP8L inválido: menos de 5 bytes.")
            elif payload[0] != 0x2F:
                parse_errors.append("Assinatura VP8L inválida (esperado 0x2F).")
            else:
                bits = struct.unpack_from("<I", payload, 1)[0]
                width = (bits & 0x3FFF) + 1
                height = ((bits >> 14) & 0x3FFF) + 1
                frame_dims = (width, height)

        offset = payload_end + (chunk_size & 1)

    if not has_image_chunk:
        parse_errors.append(
            "Arquivo WebP sem chunk de dados de imagem (esperado VP8, VP8L ou ANMF)."
        )

    dims = vp8x_dims if vp8x_dims is not None else frame_dims
    width_out = dims[0] if dims is not None else None
    height_out = dims[1] if dims is not None else None

    return WebPInfo(
        size_bytes=size_bytes,
        width=width_out,
        height=height_out,
        chunks=chunks,
        forbidden_chunks=forbidden_chunks,
        forbidden_flags=forbidden_flags,
        parse_errors=parse_errors,
    )


def check_webp_file(
    path: Path,
    *,
    max_bytes: int = DEFAULT_MAX_BYTES,
    max_width: int = DEFAULT_MAX_WIDTH,
    max_height: int = DEFAULT_MAX_HEIGHT,
) -> CheckResult:
    """Valida integridade RIFF/WebP, dimensões, peso e ausência de metadados."""
    display = _display_path(path)
    try:
        data = path.read_bytes()
    except OSError as exc:
        return CheckResult(
            kind="webp",
            path=display,
            ok=False,
            errors=[f"Falha ao ler arquivo WebP: {exc}"],
        )

    info = parse_webp_bytes(data)
    errors: list[str] = list(info.parse_errors)

    for chunk_name in info.forbidden_chunks:
        errors.append(f"Chunk de metadado proibido encontrado: {chunk_name}.")

    for flag_label in info.forbidden_flags:
        errors.append(f"Flag de metadado proibida ativa no VP8X: {flag_label}.")

    if info.size_bytes > max_bytes:
        errors.append(
            f"Tamanho em bytes excede o teto: {info.size_bytes} > {max_bytes} bytes."
        )

    if info.width is None or info.height is None:
        if not info.parse_errors:
            errors.append("Não foi possível determinar largura/altura do WebP.")
    else:
        if info.width <= 0 or info.height <= 0:
            errors.append(f"Dimensões inválidas no WebP: {info.width}x{info.height}.")
        if info.width > max_width:
            errors.append(f"Largura excede o teto: {info.width}px > {max_width}px.")
        if info.height > max_height:
            errors.append(f"Altura excede o teto: {info.height}px > {max_height}px.")

    details: dict[str, Any] = {
        "size_bytes": info.size_bytes,
        "width": info.width,
        "height": info.height,
        "chunks": info.chunks,
        "forbidden_chunks": info.forbidden_chunks,
        "forbidden_flags": info.forbidden_flags,
    }
    return CheckResult(
        kind="webp",
        path=display,
        ok=len(errors) == 0,
        errors=errors,
        details=details,
    )


def parse_frame_rate(raw: object) -> float | None:
    """Converte uma fração positiva (ex.: '30000/1001') em FPS float."""
    if not isinstance(raw, str):
        return None
    text = raw.strip()
    if not text:
        return None
    try:
        frac = Fraction(text)
    except ValueError, ZeroDivisionError:
        return None
    if frac <= 0:
        return None
    fps = float(frac)
    if not math.isfinite(fps):
        return None
    return fps


def parse_ebur128_summary(stderr: str) -> tuple[float | None, float | None]:
    """Extrai Integrated Loudness (LUFS) e True Peak (dBFS/dBTP) do stderr."""
    marker = "Summary:"
    idx = stderr.rfind(marker)
    if idx == -1:
        return None, None
    summary = stderr[idx + len(marker) :]

    lufs_match = _LUFS_RE.search(summary)
    integrated_lufs = float(lufs_match.group(1)) if lufs_match else None

    true_peak_dbtp: float | None = None
    tp_section = _TRUE_PEAK_SECTION_RE.search(summary)
    if tp_section:
        peak_match = _PEAK_RE.search(tp_section.group(1))
        if peak_match:
            true_peak_dbtp = float(peak_match.group(1))

    return integrated_lufs, true_peak_dbtp


def check_video_file(
    path: Path,
    *,
    min_lufs: float = DEFAULT_MIN_LUFS,
    max_lufs: float = DEFAULT_MAX_LUFS,
    max_tp: float = DEFAULT_MAX_TP,
    allow_silent: bool = False,
) -> CheckResult:
    """Valida MP4 H.264/yuv420p/Rec.709/CFR via ffprobe e EBU R128 via ffmpeg."""
    errors: list[str] = []
    details: dict[str, Any] = {}
    display = _display_path(path)
    resolved_path = str(path.resolve())

    ffprobe_cmd = [
        "ffprobe",
        "-v",
        "error",
        "-print_format",
        "json",
        "-show_format",
        "-show_streams",
        resolved_path,
    ]
    try:
        probe = subprocess.run(
            ffprobe_cmd,
            capture_output=True,
            text=True,
            check=False,
            timeout=FFPROBE_TIMEOUT_S,
        )
    except subprocess.TimeoutExpired:
        return CheckResult(
            kind="video",
            path=display,
            ok=False,
            errors=[f"Timeout ao executar ffprobe ({FFPROBE_TIMEOUT_S}s)."],
        )
    except OSError as exc:
        return CheckResult(
            kind="video",
            path=display,
            ok=False,
            errors=[f"Falha ao executar ffprobe: {exc}"],
        )

    if probe.returncode != 0:
        detail_err = probe.stderr.strip() or f"código {probe.returncode}"
        return CheckResult(
            kind="video",
            path=display,
            ok=False,
            errors=[f"ffprobe falhou: {detail_err}"],
        )

    try:
        payload = json.loads(probe.stdout)
    except json.JSONDecodeError as exc:
        return CheckResult(
            kind="video",
            path=display,
            ok=False,
            errors=[f"Saída JSON inválida do ffprobe: {exc}"],
        )

    if not isinstance(payload, dict):
        return CheckResult(
            kind="video",
            path=display,
            ok=False,
            errors=["Saída do ffprobe não é um objeto JSON."],
        )

    raw_streams = payload.get("streams")
    streams = (
        [s for s in raw_streams if isinstance(s, dict)]
        if isinstance(raw_streams, list)
        else []
    )
    video_stream = next((s for s in streams if s.get("codec_type") == "video"), None)
    audio_stream = next((s for s in streams if s.get("codec_type") == "audio"), None)

    if video_stream is None:
        errors.append("Nenhum stream de vídeo encontrado no arquivo.")
    else:
        expected_fields: tuple[tuple[str, str], ...] = (
            ("codec_name", "h264"),
            ("pix_fmt", "yuv420p"),
            ("color_primaries", "bt709"),
            ("color_transfer", "bt709"),
            ("color_space", "bt709"),
        )
        for field_name, expected in expected_fields:
            actual = video_stream.get(field_name)
            details[field_name] = (
                _json_safe_float(actual) if isinstance(actual, float) else actual
            )
            if actual != expected:
                errors.append(
                    f"{field_name} inválido: obtido {actual!r}, esperado {expected!r}."
                )

        r_fps = parse_frame_rate(video_stream.get("r_frame_rate"))
        avg_fps = parse_frame_rate(video_stream.get("avg_frame_rate"))
        details["r_fps"] = r_fps
        details["avg_fps"] = avg_fps
        if r_fps is None or avg_fps is None:
            errors.append(
                "FPS inválido ou ausente "
                f"(r_frame_rate={video_stream.get('r_frame_rate')!r}, "
                f"avg_frame_rate={video_stream.get('avg_frame_rate')!r})."
            )
        elif abs(r_fps - avg_fps) > MAX_FPS_DRIFT:
            errors.append(
                f"FPS não constante (VFR detectado): r_fps={r_fps:.3f}, "
                f"avg_fps={avg_fps:.3f} (tolerância {MAX_FPS_DRIFT})."
            )

    has_audio = audio_stream is not None
    details["has_audio"] = has_audio

    if not has_audio:
        if not allow_silent:
            errors.append(
                "Stream de áudio ausente (use --allow-silent para vídeos mudos)."
            )
    else:
        ffmpeg_cmd = [
            "ffmpeg",
            "-nostdin",
            "-hide_banner",
            "-i",
            resolved_path,
            "-af",
            "ebur128=peak=true",
            "-f",
            "null",
            "-",
        ]
        try:
            loud = subprocess.run(
                ffmpeg_cmd,
                capture_output=True,
                text=True,
                check=False,
                timeout=FFMPEG_TIMEOUT_S,
            )
        except subprocess.TimeoutExpired:
            errors.append(
                f"Timeout ao executar ffmpeg (ebur128) ({FFMPEG_TIMEOUT_S}s)."
            )
        except OSError as exc:
            errors.append(f"Falha ao executar ffmpeg (ebur128): {exc}")
        else:
            if loud.returncode != 0:
                stderr_lines = loud.stderr.strip().splitlines()
                tail = stderr_lines[-1] if stderr_lines else f"código {loud.returncode}"
                errors.append(f"ffmpeg (ebur128) falhou: {tail}")
            else:
                integrated_lufs, true_peak_dbtp = parse_ebur128_summary(loud.stderr)
                details["integrated_lufs"] = _json_safe_float(integrated_lufs)
                details["true_peak_dbtp"] = _json_safe_float(true_peak_dbtp)
                if integrated_lufs is None or true_peak_dbtp is None:
                    errors.append(
                        "Não foi possível extrair Summary EBU R128 "
                        "(I LUFS / True peak) do stderr do ffmpeg."
                    )
                else:
                    if not math.isfinite(integrated_lufs):
                        errors.append(
                            f"Loudness integrado não finito (possível trilha muda): "
                            f"{integrated_lufs} LUFS "
                            f"(esperado {min_lufs:.1f} a {max_lufs:.1f} LUFS)."
                        )
                    elif not (min_lufs <= integrated_lufs <= max_lufs):
                        errors.append(
                            f"Loudness integrado fora da faixa: "
                            f"{integrated_lufs:.2f} LUFS "
                            f"(esperado {min_lufs:.1f} a {max_lufs:.1f} LUFS)."
                        )
                    if not math.isfinite(true_peak_dbtp):
                        errors.append(
                            f"True peak não finito (possível trilha muda): "
                            f"{true_peak_dbtp} dBTP (teto {max_tp:.1f} dBTP)."
                        )
                    elif true_peak_dbtp > max_tp:
                        errors.append(
                            f"True peak acima do teto: "
                            f"{true_peak_dbtp:.2f} dBTP > {max_tp:.1f} dBTP."
                        )

    return CheckResult(
        kind="video",
        path=display,
        ok=len(errors) == 0,
        errors=errors,
        details=details,
    )


def extract_last_json_object(text: str) -> dict[str, Any] | None:
    """Extrai o último objeto JSON top-level válido, ignorando ruído anterior."""
    decoder = json.JSONDecoder()
    last_obj: dict[str, Any] | None = None
    pos = 0
    length = len(text)
    while pos < length:
        brace = text.find("{", pos)
        if brace == -1:
            break
        try:
            obj, end = decoder.raw_decode(text, brace)
        except json.JSONDecodeError:
            pos = brace + 1
            continue
        if isinstance(obj, dict):
            last_obj = obj
        pos = end
    return last_obj


def check_template_dir(
    template_dir: Path,
    *,
    hyperframes_version: str = DEFAULT_HYPERFRAMES_VERSION,
) -> CheckResult:
    """Valida um diretório de template HyperFrames e limpa `.hyperframes/` sempre."""
    _validate_hyperframes_version(hyperframes_version)
    cmd = [
        "npx",
        "--yes",
        f"hyperframes@{hyperframes_version}",
        "check",
        "--json",
        "--strict",
    ]
    errors: list[str] = []
    details: dict[str, Any] = {"hyperframes_version": hyperframes_version}
    display = _display_path(template_dir)
    cache_dir = template_dir / ".hyperframes"
    cleanup_error: str | None = None
    proc: subprocess.CompletedProcess[str] | None = None

    try:
        try:
            proc = subprocess.run(
                cmd,
                cwd=template_dir,
                capture_output=True,
                text=True,
                check=False,
                timeout=NPX_TIMEOUT_S,
            )
        except subprocess.TimeoutExpired:
            errors.append(f"Timeout ao executar npx/hyperframes ({NPX_TIMEOUT_S}s).")
        except OSError as exc:
            errors.append(f"Falha ao executar npx/hyperframes: {exc}")
    finally:
        if cache_dir.exists() or cache_dir.is_symlink():
            try:
                if cache_dir.is_symlink() or cache_dir.is_file():
                    cache_dir.unlink()
                else:
                    shutil.rmtree(cache_dir)
            except OSError as exc:
                cleanup_error = (
                    f"Falha ao remover diretório de cache '.hyperframes': {exc}"
                )

    if cache_dir.exists() or cache_dir.is_symlink():
        errors.append(
            cleanup_error
            or "Diretório de cache '.hyperframes' ainda existe após a limpeza."
        )
    elif cleanup_error is not None:
        errors.append(cleanup_error)

    if proc is not None:
        details["returncode"] = proc.returncode
        payload = extract_last_json_object(proc.stdout)

        if proc.returncode != 0:
            errors.append(f"HyperFrames retornou código {proc.returncode}.")

        if payload is None:
            errors.append(
                "Saída JSON válida não encontrada na resposta do HyperFrames."
            )
        else:
            details["hyperframes_ok"] = payload.get("ok")
            if payload.get("ok") is not True:
                errors.append(
                    f"HyperFrames reportou ok={payload.get('ok')!r} (esperado True)."
                )

            raw_errors = payload.get("errors")
            if raw_errors is None:
                hf_errors: list[Any] = []
            elif isinstance(raw_errors, list):
                hf_errors = raw_errors
            else:
                errors.append("Campo 'errors' no JSON do HyperFrames não é uma lista.")
                hf_errors = [raw_errors]

            details["hyperframes_errors_count"] = len(hf_errors)
            if hf_errors:
                errors.append(
                    f"HyperFrames reportou {len(hf_errors)} erro(s): {hf_errors!r}."
                )

    return CheckResult(
        kind="template",
        path=display,
        ok=len(errors) == 0,
        errors=errors,
        details=details,
    )


def discover_files_by_suffix(paths: list[Path], suffix: str) -> list[Path]:
    """Expande arquivos e diretórios recursivamente filtrando pelo sufixo."""
    target_suffix = suffix.lower()
    found: set[Path] = set()
    for raw_path in paths:
        if not raw_path.exists():
            raise TargetDiscoveryError(f"Caminho não encontrado: {raw_path}")
        if raw_path.is_dir():
            for candidate in raw_path.rglob("*"):
                if (
                    candidate.is_file()
                    and candidate.suffix.lower() == target_suffix
                    and not (IGNORED_DIR_NAMES & set(candidate.parts))
                ):
                    found.add(candidate)
        elif raw_path.is_file():
            found.add(raw_path)
        else:
            raise TargetDiscoveryError(f"Caminho inválido: {raw_path}")

    result = sorted(found, key=lambda p: p.as_posix())
    if not result:
        raise TargetDiscoveryError(
            f"Nenhum arquivo '{suffix}' encontrado nos caminhos informados."
        )
    return result


def discover_template_dirs(paths: list[Path]) -> list[Path]:
    """Descobre diretórios de template contendo `index.html` em ordem alfabética."""
    found: set[Path] = set()
    for raw_path in paths:
        if not raw_path.exists():
            raise TargetDiscoveryError(f"Diretório não encontrado: {raw_path}")
        if not raw_path.is_dir():
            raise TargetDiscoveryError(
                f"Alvo de template precisa ser um diretório: {raw_path}"
            )
        if (raw_path / "index.html").is_file():
            found.add(raw_path)
            continue
        for index_file in raw_path.rglob("index.html"):
            if not index_file.is_file():
                continue
            rel_parts = set(index_file.relative_to(raw_path).parts)
            if IGNORED_DIR_NAMES & rel_parts:
                continue
            found.add(index_file.parent)

    result = sorted(found, key=lambda p: p.as_posix())
    if not result:
        raise TargetDiscoveryError(
            "Nenhum diretório de template com index.html encontrado."
        )
    return result


def _validate_webp_limits(max_bytes: int, max_width: int, max_height: int) -> None:
    if max_bytes <= 0 or max_width <= 0 or max_height <= 0:
        raise TargetDiscoveryError(
            "--max-bytes, --max-width e --max-height devem ser maiores que zero."
        )


def _validate_video_limits(min_lufs: float, max_lufs: float, max_tp: float) -> None:
    if not (
        math.isfinite(min_lufs) and math.isfinite(max_lufs) and math.isfinite(max_tp)
    ):
        raise TargetDiscoveryError(
            "--min-lufs, --max-lufs e --max-tp devem ser números finitos."
        )
    if not (min_lufs < max_lufs):
        raise TargetDiscoveryError("--min-lufs deve ser menor que --max-lufs.")


def _validate_hyperframes_version(version: str) -> None:
    if not _VERSION_RE.match(version):
        raise TargetDiscoveryError(f"Versão do HyperFrames inválida: {version!r}.")


def _add_webp_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--max-bytes",
        type=int,
        default=DEFAULT_MAX_BYTES,
        help=f"Tamanho máximo em bytes (padrão: {DEFAULT_MAX_BYTES}).",
    )
    parser.add_argument(
        "--max-width",
        type=int,
        default=DEFAULT_MAX_WIDTH,
        help=f"Largura máxima em pixels (padrão: {DEFAULT_MAX_WIDTH}).",
    )
    parser.add_argument(
        "--max-height",
        type=int,
        default=DEFAULT_MAX_HEIGHT,
        help=f"Altura máxima em pixels (padrão: {DEFAULT_MAX_HEIGHT}).",
    )


def _add_video_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--min-lufs",
        type=float,
        default=DEFAULT_MIN_LUFS,
        help=f"Mínimo de loudness integrado em LUFS (padrão: {DEFAULT_MIN_LUFS}).",
    )
    parser.add_argument(
        "--max-lufs",
        type=float,
        default=DEFAULT_MAX_LUFS,
        help=f"Máximo de loudness integrado em LUFS (padrão: {DEFAULT_MAX_LUFS}).",
    )
    parser.add_argument(
        "--max-tp",
        type=float,
        default=DEFAULT_MAX_TP,
        help=f"Teto de True Peak em dBTP (padrão: {DEFAULT_MAX_TP}).",
    )
    parser.add_argument(
        "--allow-silent",
        action="store_true",
        default=False,
        help="Permite arquivos de vídeo sem stream de áudio.",
    )


def _add_template_flags(parser: argparse.ArgumentParser) -> None:
    parser.add_argument(
        "--hyperframes-version",
        default=DEFAULT_HYPERFRAMES_VERSION,
        help=(
            "Versão exata do pacote hyperframes no npx "
            f"(padrão: {DEFAULT_HYPERFRAMES_VERSION})."
        ),
    )


def build_parser() -> argparse.ArgumentParser:
    """Constrói o parser CLI com subcomandos webp, video, templates e all."""
    parser = argparse.ArgumentParser(
        prog="qa_media.py",
        description="QA automatizado de mídia (WebP, vídeo MP4 e HyperFrames).",
    )
    sub = parser.add_subparsers(dest="command", required=True)

    webp_p = sub.add_parser("webp", help="Valida arquivos ou diretórios .webp.")
    webp_p.add_argument("paths", nargs="+", type=Path, help="Arquivos/diretórios WebP.")
    _add_webp_flags(webp_p)
    webp_p.add_argument("--json", dest="as_json", action="store_true", default=False)

    video_p = sub.add_parser("video", help="Valida arquivos ou diretórios .mp4.")
    video_p.add_argument("paths", nargs="+", type=Path, help="Arquivos/diretórios MP4.")
    _add_video_flags(video_p)
    video_p.add_argument("--json", dest="as_json", action="store_true", default=False)

    tpl_p = sub.add_parser(
        "templates",
        help="Valida diretórios de templates HyperFrames em série.",
    )
    tpl_p.add_argument(
        "paths",
        nargs="*",
        type=Path,
        default=[],
        help=(
            "Diretório pai ou diretórios com index.html "
            f"(padrão: {DEFAULT_TEMPLATES_DIR})."
        ),
    )
    _add_template_flags(tpl_p)
    tpl_p.add_argument("--json", dest="as_json", action="store_true", default=False)

    all_p = sub.add_parser(
        "all",
        help="Executa as seções de QA cujos diretórios foram informados.",
    )
    all_p.add_argument(
        "--webp-dir",
        dest="webp_dirs",
        action="append",
        type=Path,
        default=[],
        help="Arquivo ou diretório de WebPs (repetível).",
    )
    all_p.add_argument(
        "--video-dir",
        dest="video_dirs",
        action="append",
        type=Path,
        default=[],
        help="Arquivo ou diretório de MP4s (repetível).",
    )
    all_p.add_argument(
        "--templates-dir",
        dest="templates_dir",
        type=Path,
        default=None,
        help="Diretório de templates HyperFrames.",
    )
    _add_webp_flags(all_p)
    _add_video_flags(all_p)
    _add_template_flags(all_p)
    all_p.add_argument("--json", dest="as_json", action="store_true", default=False)

    return parser


def build_report(results: list[CheckResult]) -> dict[str, Any]:
    """Monta o dicionário estruturado de relatório."""
    failed = sum(1 for item in results if not item.ok)
    passed = len(results) - failed
    return {
        "ok": failed == 0,
        "summary": {"passed": passed, "failed": failed},
        "results": [asdict(item) for item in results],
    }


def _print_human_report(report: dict[str, Any]) -> None:
    for item in report["results"]:
        status = "OK" if item["ok"] else "FALHA"
        print(f"[{status}] ({item['kind']}) {item['path']}")
        for err in item["errors"]:
            print(f"  - {err}")
    summary = report["summary"]
    print(f"Resumo: {summary['passed']} aprovado(s), {summary['failed']} falha(s).")


def _emit_usage_error(message: str, *, as_json: bool) -> int:
    if as_json:
        payload = {
            "ok": False,
            "summary": {"passed": 0, "failed": 0},
            "error": message,
            "results": [],
        }
        print(json.dumps(payload, ensure_ascii=False, indent=2, allow_nan=False))
    else:
        print(f"Erro: {message}", file=sys.stderr)
    return 2


def main(argv: list[str] | None = None) -> int:
    """Ponto de entrada CLI. Retorna 0 (ok), 1 (falhas) ou 2 (uso/sem alvos)."""
    parser = build_parser()
    args = parser.parse_args(argv)
    as_json: bool = bool(args.as_json)
    results: list[CheckResult] = []

    try:
        if args.command == "webp":
            _validate_webp_limits(args.max_bytes, args.max_width, args.max_height)
            files = discover_files_by_suffix(args.paths, ".webp")
            results = [
                check_webp_file(
                    path,
                    max_bytes=args.max_bytes,
                    max_width=args.max_width,
                    max_height=args.max_height,
                )
                for path in files
            ]
        elif args.command == "video":
            _validate_video_limits(args.min_lufs, args.max_lufs, args.max_tp)
            files = discover_files_by_suffix(args.paths, ".mp4")
            results = [
                check_video_file(
                    path,
                    min_lufs=args.min_lufs,
                    max_lufs=args.max_lufs,
                    max_tp=args.max_tp,
                    allow_silent=args.allow_silent,
                )
                for path in files
            ]
        elif args.command == "templates":
            _validate_hyperframes_version(args.hyperframes_version)
            target_paths = args.paths if args.paths else [DEFAULT_TEMPLATES_DIR]
            tpl_dirs = discover_template_dirs(target_paths)
            for tpl_dir in tpl_dirs:
                results.append(
                    check_template_dir(
                        tpl_dir,
                        hyperframes_version=args.hyperframes_version,
                    )
                )
        elif args.command == "all":
            has_webp = bool(args.webp_dirs)
            has_video = bool(args.video_dirs)
            has_templates = args.templates_dir is not None
            if not (has_webp or has_video or has_templates):
                raise TargetDiscoveryError(
                    "Informe ao menos um alvo (--webp-dir, --video-dir ou "
                    "--templates-dir)."
                )
            if has_webp:
                _validate_webp_limits(args.max_bytes, args.max_width, args.max_height)
                webp_files = discover_files_by_suffix(args.webp_dirs, ".webp")
                results.extend(
                    check_webp_file(
                        path,
                        max_bytes=args.max_bytes,
                        max_width=args.max_width,
                        max_height=args.max_height,
                    )
                    for path in webp_files
                )
            if has_video:
                _validate_video_limits(args.min_lufs, args.max_lufs, args.max_tp)
                video_files = discover_files_by_suffix(args.video_dirs, ".mp4")
                results.extend(
                    check_video_file(
                        path,
                        min_lufs=args.min_lufs,
                        max_lufs=args.max_lufs,
                        max_tp=args.max_tp,
                        allow_silent=args.allow_silent,
                    )
                    for path in video_files
                )
            if has_templates:
                _validate_hyperframes_version(args.hyperframes_version)
                tpl_dirs = discover_template_dirs([args.templates_dir])
                for tpl_dir in tpl_dirs:
                    results.append(
                        check_template_dir(
                            tpl_dir,
                            hyperframes_version=args.hyperframes_version,
                        )
                    )
    except TargetDiscoveryError as exc:
        return _emit_usage_error(str(exc), as_json=as_json)

    report = build_report(results)
    if as_json:
        print(json.dumps(report, ensure_ascii=False, indent=2, allow_nan=False))
    else:
        _print_human_report(report)
    return 0 if report["ok"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
