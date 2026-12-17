"""Testes unitários do QA de mídia (`media-studio/scripts/qa_media.py`)."""

from __future__ import annotations

import importlib.util
import json
import shutil
import struct
import subprocess
import sys
from pathlib import Path
from types import ModuleType
from typing import Any

import pytest

RAIZ = Path(__file__).resolve().parents[2]
SCRIPT_PATH = RAIZ / "media-studio" / "scripts" / "qa_media.py"


def _load_qa_media() -> ModuleType:
    spec = importlib.util.spec_from_file_location("qa_media", SCRIPT_PATH)
    assert spec is not None and spec.loader is not None, (
        f"Script não encontrado em {SCRIPT_PATH}"
    )
    module = importlib.util.module_from_spec(spec)
    sys.modules["qa_media"] = module
    spec.loader.exec_module(module)
    return module


def _make_riff_webp(chunks: list[tuple[bytes, bytes]]) -> bytes:
    body = bytearray(b"WEBP")
    for fourcc, payload in chunks:
        assert len(fourcc) == 4
        body.extend(fourcc)
        body.extend(struct.pack("<I", len(payload)))
        body.extend(payload)
        if len(payload) % 2 == 1:
            body.append(0)
    return b"RIFF" + struct.pack("<I", len(body)) + bytes(body)


def _make_vp8_payload(width: int, height: int) -> bytes:
    # 3-byte frame tag (bit 0 = 0 -> keyframe), start code 9d 01 2a, 14-bit w & h
    return (
        bytes([0x10, 0x00, 0x00])
        + b"\x9d\x01\x2a"
        + struct.pack("<HH", width & 0x3FFF, height & 0x3FFF)
        + b"\x00\x00"
    )


def _make_vp8l_payload(width: int, height: int) -> bytes:
    bits = ((width - 1) & 0x3FFF) | (((height - 1) & 0x3FFF) << 14)
    return b"\x2f" + struct.pack("<I", bits)


def _make_vp8x_payload(width: int, height: int, flags: int = 0) -> bytes:
    w_m1 = width - 1
    h_m1 = height - 1
    return (
        bytes([flags, 0, 0, 0])
        + bytes([w_m1 & 0xFF, (w_m1 >> 8) & 0xFF, (w_m1 >> 16) & 0xFF])
        + bytes([h_m1 & 0xFF, (h_m1 >> 8) & 0xFF, (h_m1 >> 16) & 0xFF])
    )


def _ffprobe_json(
    *,
    has_audio: bool = True,
    video_overrides: dict[str, str] | None = None,
) -> str:
    video_stream: dict[str, Any] = {
        "codec_type": "video",
        "codec_name": "h264",
        "pix_fmt": "yuv420p",
        "color_primaries": "bt709",
        "color_transfer": "bt709",
        "color_space": "bt709",
        "r_frame_rate": "30/1",
        "avg_frame_rate": "30/1",
    }
    if video_overrides:
        video_stream.update(video_overrides)
    streams: list[dict[str, Any]] = [video_stream]
    if has_audio:
        streams.append({"codec_type": "audio", "codec_name": "aac"})
    return json.dumps({"streams": streams, "format": {"duration": "5.0"}})


def _ebur128_stderr(integrated_lufs: float, true_peak_dbtp: float) -> str:
    return (
        "[Parsed_ebur128_0 @ 0x1] t: 4.9  M: -16.2 S: -16.4  I: -16.4 LUFS\n"
        "[Parsed_ebur128_0 @ 0x1] Summary:\n\n"
        "  Integrated loudness:\n"
        f"    I:         {integrated_lufs:.1f} LUFS\n"
        "    Threshold: -26.5 LUFS\n\n"
        "  Loudness range:\n"
        "    LRA:         3.1 LU\n"
        "    Threshold: -36.5 LUFS\n"
        "    LRA low:   -18.0 LUFS\n"
        "    LRA high:  -14.9 LUFS\n\n"
        "  True peak:\n"
        f"    Peak:       {true_peak_dbtp:.1f} dBFS\n"
    )


# ---------------------------------------------------------------------------
# WebP: parser binário RIFF/WebP puro
# ---------------------------------------------------------------------------


def test_webp_vp8_valido_passa(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    img = tmp_path / "cena.webp"
    img.write_bytes(_make_riff_webp([(b"VP8 ", _make_vp8_payload(1280, 720))]))

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["summary"] == {"passed": 1, "failed": 0}
    res = report["results"][0]
    assert res["ok"] is True
    assert res["details"]["width"] == 1280
    assert res["details"]["height"] == 720


def test_webp_vp8l_valido_passa(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    img = tmp_path / "icone.webp"
    img.write_bytes(_make_riff_webp([(b"VP8L", _make_vp8l_payload(512, 384))]))

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["results"][0]["details"]["width"] == 512
    assert report["results"][0]["details"]["height"] == 384


def test_webp_vp8x_limpo_com_chunk_impar_passa(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    # Chunk ALPH com 3 bytes (ímpar) testa o padding de 1 byte do RIFF.
    data = _make_riff_webp(
        [
            (b"VP8X", _make_vp8x_payload(1600, 900, flags=0x10)),
            (b"ALPH", b"\x00\x01\x02"),
            (b"VP8 ", _make_vp8_payload(1600, 900)),
        ]
    )
    img = tmp_path / "alpha.webp"
    img.write_bytes(data)

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["results"][0]["details"]["width"] == 1600
    assert report["results"][0]["details"]["height"] == 900


@pytest.mark.parametrize(
    ("chunk_fourcc", "flag_bit"),
    [
        (b"EXIF", 0x08),
        (b"XMP ", 0x04),
        (b"ICCP", 0x20),
    ],
)
def test_webp_com_chunk_de_metadado_proibido_falha(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    chunk_fourcc: bytes,
    flag_bit: int,
) -> None:
    qa = _load_qa_media()
    data = _make_riff_webp(
        [
            (b"VP8X", _make_vp8x_payload(800, 600, flags=flag_bit)),
            (b"VP8 ", _make_vp8_payload(800, 600)),
            (chunk_fourcc, b"meta-bytes"),
        ]
    )
    img = tmp_path / "sujo.webp"
    img.write_bytes(data)

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False
    assert report["summary"] == {"passed": 0, "failed": 1}
    assert any(
        chunk_fourcc.decode("ascii").strip() in err
        for err in report["results"][0]["errors"]
    )


@pytest.mark.parametrize("flag_bit", [0x08, 0x04, 0x20])
def test_webp_vp8x_com_flag_proibida_sem_chunk_falha(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    flag_bit: int,
) -> None:
    qa = _load_qa_media()
    data = _make_riff_webp(
        [
            (b"VP8X", _make_vp8x_payload(800, 600, flags=flag_bit)),
            (b"VP8 ", _make_vp8_payload(800, 600)),
        ]
    )
    img = tmp_path / "flag_only.webp"
    img.write_bytes(data)

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False
    assert len(report["results"][0]["errors"]) >= 1


@pytest.mark.parametrize(
    "payload",
    [
        b"NOT_RIFF_DATA",
        b"RIFF\x10\x00\x00\x00WAVE12345678",
        b"RIFF\xff\x00\x00\x00WEBP",  # truncado
        _make_riff_webp([(b"VP8 ", b"\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00")]),
        _make_riff_webp([(b"VP8L", b"\x00\x00\x00\x00\x00")]),
    ],
)
def test_webp_truncado_ou_invalido_falha(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], payload: bytes
) -> None:
    qa = _load_qa_media()
    img = tmp_path / "quebrado.webp"
    img.write_bytes(payload)

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False
    assert report["results"][0]["ok"] is False


def test_webp_excedendo_max_bytes_e_dimensoes_falha(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    img = tmp_path / "grande.webp"
    img.write_bytes(
        _make_riff_webp([(b"VP8 ", _make_vp8_payload(1800, 1700) + b"\x00" * 400)])
    )

    rc = qa.main(
        [
            "webp",
            str(img),
            "--max-bytes",
            "100",
            "--max-width",
            "1600",
            "--max-height",
            "1600",
            "--json",
        ]
    )
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    errors = " ".join(report["results"][0]["errors"])
    assert "bytes" in errors.lower()
    assert "largura" in errors.lower()
    assert "altura" in errors.lower()


def test_webp_varredura_recursiva_e_diretorio_vazio(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    vazio = tmp_path / "vazio"
    vazio.mkdir()
    assert qa.main(["webp", str(vazio), "--json"]) == 2
    capsys.readouterr()

    sub = tmp_path / "imagens" / "nested"
    sub.mkdir(parents=True)
    (sub / "a.webp").write_bytes(
        _make_riff_webp([(b"VP8L", _make_vp8l_payload(64, 64))])
    )
    (tmp_path / "imagens" / "b.webp").write_bytes(
        _make_riff_webp([(b"VP8 ", _make_vp8_payload(320, 240))])
    )

    rc = qa.main(["webp", str(tmp_path / "imagens"), "--json"])
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["summary"] == {"passed": 2, "failed": 0}


# ---------------------------------------------------------------------------
# Video: ffprobe + ffmpeg ebur128
# ---------------------------------------------------------------------------


def _patch_video_subprocess(
    monkeypatch: pytest.MonkeyPatch,
    *,
    ffprobe_stdout: str = "",
    ffprobe_rc: int = 0,
    ffprobe_stderr: str = "",
    ffmpeg_stderr: str = "",
    ffmpeg_rc: int = 0,
    calls: list[list[str]] | None = None,
) -> None:
    def fake_run(
        cmd: list[str],
        **kwargs: Any,
    ) -> subprocess.CompletedProcess[str]:
        if calls is not None:
            calls.append(list(cmd))
        exe = cmd[0]
        if exe == "ffprobe":
            return subprocess.CompletedProcess(
                cmd, ffprobe_rc, ffprobe_stdout, ffprobe_stderr
            )
        if exe == "ffmpeg":
            return subprocess.CompletedProcess(cmd, ffmpeg_rc, "", ffmpeg_stderr)
        raise AssertionError(f"Comando inesperado: {cmd}")

    monkeypatch.setattr(subprocess, "run", fake_run)


def test_video_rec709_valido_passa(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "master.mp4"
    mp4.write_bytes(b"fake-mp4")
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(),
        ffmpeg_stderr=_ebur128_stderr(-16.4, -1.4),
    )

    rc = qa.main(["video", str(mp4), "--json"])
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    details = report["results"][0]["details"]
    assert details["integrated_lufs"] == pytest.approx(-16.4)
    assert details["true_peak_dbtp"] == pytest.approx(-1.4)


def test_video_lufs_no_limite_padrao_e_customizado(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "lufs.mp4"
    mp4.write_bytes(b"fake-mp4")
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(),
        ffmpeg_stderr=_ebur128_stderr(-16.8, -1.5),
    )

    assert qa.main(["video", str(mp4), "--json"]) == 0
    capsys.readouterr()

    rc = qa.main(["video", str(mp4), "--min-lufs", "-16.5", "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False
    assert any("LUFS" in err for err in report["results"][0]["errors"])


@pytest.mark.parametrize(
    ("overrides", "expected_fragment"),
    [
        ({"color_space": "smpte170m"}, "color_space"),
        ({"pix_fmt": "yuv444p"}, "pix_fmt"),
        ({"r_frame_rate": "30/1", "avg_frame_rate": "24/1"}, "FPS"),
        ({"codec_name": "vp9"}, "codec_name"),
        ({"color_primaries": "bt470bg"}, "color_primaries"),
        ({"color_transfer": "smpte170m"}, "color_transfer"),
    ],
)
def test_video_parametros_invalidos_falham(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
    overrides: dict[str, str],
    expected_fragment: str,
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "bad.mp4"
    mp4.write_bytes(b"fake-mp4")
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(video_overrides=overrides),
        ffmpeg_stderr=_ebur128_stderr(-16.0, -1.5),
    )

    rc = qa.main(["video", str(mp4), "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert any(
        expected_fragment.lower() in err.lower()
        for err in report["results"][0]["errors"]
    )


def test_video_sem_audio_falha_por_padrao_e_passa_com_allow_silent(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "silent.mp4"
    mp4.write_bytes(b"fake-mp4")
    calls: list[list[str]] = []
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(has_audio=False),
        calls=calls,
    )

    assert qa.main(["video", str(mp4), "--json"]) == 1
    capsys.readouterr()

    calls.clear()
    rc = qa.main(["video", str(mp4), "--allow-silent", "--json"])
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert [c[0] for c in calls] == ["ffprobe"]


def test_video_true_peak_acima_do_teto_falha(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "peak.mp4"
    mp4.write_bytes(b"fake-mp4")
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(),
        ffmpeg_stderr=_ebur128_stderr(-16.0, -0.5),
    )

    rc = qa.main(["video", str(mp4), "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert any("peak" in err.lower() for err in report["results"][0]["errors"])


def test_video_erro_ffprobe_e_ffmpeg(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "err.mp4"
    mp4.write_bytes(b"fake-mp4")

    _patch_video_subprocess(
        monkeypatch,
        ffprobe_rc=1,
        ffprobe_stderr="Invalid data found",
    )
    assert qa.main(["video", str(mp4), "--json"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert any("ffprobe" in err.lower() for err in report["results"][0]["errors"])

    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(),
        ffmpeg_rc=1,
        ffmpeg_stderr="Error decoding audio",
    )
    assert qa.main(["video", str(mp4), "--json"]) == 1
    report = json.loads(capsys.readouterr().out)
    assert any("ffmpeg" in err.lower() for err in report["results"][0]["errors"])


# ---------------------------------------------------------------------------
# Templates: HyperFrames check em série + limpeza obrigatória de .hyperframes
# ---------------------------------------------------------------------------


def test_templates_executa_em_serie_e_limpa_hyperframes_em_sucesso(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    root = tmp_path / "templates"
    (root / "shared").mkdir(parents=True)
    for name in ("b-template", "a-template"):
        tpl = root / name
        tpl.mkdir(parents=True)
        (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    order: list[str] = []
    commands: list[list[str]] = []

    def fake_run(
        cmd: list[str],
        **kwargs: Any,
    ) -> subprocess.CompletedProcess[str]:
        cwd = Path(kwargs["cwd"])
        order.append(cwd.name)
        commands.append(list(cmd))
        cache_dir = cwd / ".hyperframes" / "cache"
        cache_dir.mkdir(parents=True, exist_ok=True)
        (cache_dir / "check.json").write_text('{"hash": "deadbeef"}', encoding="utf-8")
        stdout = (
            "npm warn exec aviso antes do json\n"
            '{"ok": true, "errors": [], "warnings": []}\n'
        )
        return subprocess.CompletedProcess(cmd, 0, stdout, "")

    monkeypatch.setattr(subprocess, "run", fake_run)

    rc = qa.main(["templates", str(root), "--json"])
    assert rc == 0
    assert order == ["a-template", "b-template"]
    assert commands[0] == [
        "npx",
        "--yes",
        "hyperframes@0.10.43",
        "check",
        "--json",
        "--strict",
    ]
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["summary"] == {"passed": 2, "failed": 0}
    assert not (root / "a-template" / ".hyperframes").exists()
    assert not (root / "b-template" / ".hyperframes").exists()


def test_templates_falha_e_ainda_apaga_hyperframes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    tpl = tmp_path / "hero"
    tpl.mkdir()
    (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    def fake_run(
        cmd: list[str],
        **kwargs: Any,
    ) -> subprocess.CompletedProcess[str]:
        cwd = Path(kwargs["cwd"])
        (cwd / ".hyperframes").mkdir(exist_ok=True)
        (cwd / ".hyperframes" / "check.json").write_text("{}", encoding="utf-8")
        return subprocess.CompletedProcess(
            cmd, 1, '{"ok": false, "errors": ["missing asset"]}\n', ""
        )

    monkeypatch.setattr(subprocess, "run", fake_run)

    rc = qa.main(["templates", str(tpl), "--hyperframes-version", "0.10.44", "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False
    assert not (tpl / ".hyperframes").exists()


def test_templates_excecao_ainda_apaga_hyperframes(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    qa = _load_qa_media()
    tpl = tmp_path / "crash"
    tpl.mkdir()
    (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    def fake_run(
        cmd: list[str],
        **kwargs: Any,
    ) -> subprocess.CompletedProcess[str]:
        cwd = Path(kwargs["cwd"])
        (cwd / ".hyperframes" / "cache").mkdir(parents=True, exist_ok=True)
        (cwd / ".hyperframes" / "cache" / "check.json").write_text(
            '{"cache_entry": "local-check"}', encoding="utf-8"
        )
        raise RuntimeError("falha simulada no npx")

    monkeypatch.setattr(subprocess, "run", fake_run)

    with pytest.raises(RuntimeError, match="falha simulada"):
        qa.check_template_dir(tpl, hyperframes_version="0.10.43")

    assert not (tpl / ".hyperframes").exists()


# ---------------------------------------------------------------------------
# Subcomando `all`, exit codes e saída texto/JSON
# ---------------------------------------------------------------------------


def test_all_sem_alvos_retorna_exit_2(capsys: pytest.CaptureFixture[str]) -> None:
    qa = _load_qa_media()
    rc = qa.main(["all", "--json"])
    assert rc == 2
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is False


def test_all_combina_secoes_e_retorna_0_ou_1(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    webp_dir = tmp_path / "webps"
    webp_dir.mkdir()
    (webp_dir / "ok.webp").write_bytes(
        _make_riff_webp([(b"VP8 ", _make_vp8_payload(640, 360))])
    )

    video_dir = tmp_path / "videos"
    video_dir.mkdir()
    (video_dir / "clip.mp4").write_bytes(b"mp4")

    tpl_dir = tmp_path / "templates"
    (tpl_dir / "hero").mkdir(parents=True)
    (tpl_dir / "hero" / "index.html").write_text("<html></html>", encoding="utf-8")

    def fake_run(
        cmd: list[str],
        **kwargs: Any,
    ) -> subprocess.CompletedProcess[str]:
        exe = cmd[0]
        if exe == "ffprobe":
            return subprocess.CompletedProcess(cmd, 0, _ffprobe_json(), "")
        if exe == "ffmpeg":
            return subprocess.CompletedProcess(cmd, 0, "", _ebur128_stderr(-16.0, -1.2))
        if exe == "npx":
            return subprocess.CompletedProcess(cmd, 0, '{"ok": true, "errors": []}', "")
        raise AssertionError(f"Comando inesperado: {cmd}")

    monkeypatch.setattr(subprocess, "run", fake_run)

    rc = qa.main(
        [
            "all",
            "--webp-dir",
            str(webp_dir),
            "--video-dir",
            str(video_dir),
            "--templates-dir",
            str(tpl_dir),
            "--json",
        ]
    )
    assert rc == 0
    report = json.loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["summary"] == {"passed": 3, "failed": 0}
    assert {r["kind"] for r in report["results"]} == {"webp", "video", "template"}

    # Agora adiciona um WebP inválido e valida exit 1 e saída legível sem --json
    (webp_dir / "ruim.webp").write_bytes(b"BROKEN")
    rc_fail = qa.main(["all", "--webp-dir", str(webp_dir)])
    assert rc_fail == 1
    out_txt = capsys.readouterr().out
    assert "FALHA" in out_txt
    assert "1 aprovado" in out_txt.lower() or "aprovados: 1" in out_txt.lower()


def test_video_fps_zero_e_limiares_invalidos(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "zero_fps.mp4"
    mp4.write_bytes(b"mp4")

    assert (
        qa.main(["video", str(mp4), "--min-lufs", "-12", "--max-lufs", "-16", "--json"])
        == 2
    )
    capsys.readouterr()

    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(
            video_overrides={"r_frame_rate": "0/0", "avg_frame_rate": "0/0"}
        ),
        ffmpeg_stderr=_ebur128_stderr(-16.0, -1.5),
    )
    rc = qa.main(["video", str(mp4), "--json"])
    assert rc == 1
    report = json.loads(capsys.readouterr().out)
    assert any("fps" in err.lower() for err in report["results"][0]["errors"])


def test_templates_ok_true_mas_com_erros_ou_returncode_diferente_de_zero(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    tpl = tmp_path / "strict"
    tpl.mkdir()
    (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    # returncode 0, ok true, mas errors não vazio -> falha
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda cmd, **kwargs: subprocess.CompletedProcess(
            cmd, 0, '{"ok": true, "errors": ["erro estrito"]}', ""
        ),
    )
    assert qa.main(["templates", str(tpl), "--json"]) == 1
    capsys.readouterr()

    # returncode 1, ok true, errors vazio -> falha
    monkeypatch.setattr(
        subprocess,
        "run",
        lambda cmd, **kwargs: subprocess.CompletedProcess(
            cmd, 1, '{"ok": true, "errors": []}', ""
        ),
    )
    assert qa.main(["templates", str(tpl), "--json"]) == 1
    capsys.readouterr()


# ---------------------------------------------------------------------------
# Regressões de segurança, JSON estrito, parser WebP/ebur128 e cleanup
# ---------------------------------------------------------------------------


def _strict_json_loads(raw: str) -> dict[str, Any]:
    def _reject_non_rfc_constant(token: str) -> Any:
        raise ValueError(f"Constante JSON não RFC 8259: {token}")

    parsed = json.loads(raw, parse_constant=_reject_non_rfc_constant)
    assert isinstance(parsed, dict)
    return parsed


def test_video_trilha_muda_inf_gera_json_estrito_e_falha(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "mudo.mp4"
    mp4.write_bytes(b"fake-mp4")
    stderr_inf = (
        "[Parsed_ebur128_0 @ 0x1] Summary:\n\n"
        "  Integrated loudness:\n"
        "    I:         -inf LUFS\n"
        "    Threshold: -70.0 LUFS\n\n"
        "  True peak:\n"
        "    Peak:       -inf dBFS\n"
    )
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(),
        ffmpeg_stderr=stderr_inf,
    )

    rc = qa.main(["video", str(mp4), "--json"])
    assert rc == 1
    raw_out = capsys.readouterr().out
    assert "-Infinity" not in raw_out
    assert "Infinity" not in raw_out
    assert "NaN" not in raw_out
    report = _strict_json_loads(raw_out)
    assert report["ok"] is False
    details = report["results"][0]["details"]
    assert details["integrated_lufs"] == "-inf"
    assert details["true_peak_dbtp"] == "-inf"
    errors_joined = " ".join(report["results"][0]["errors"]).lower()
    assert "loudness" in errors_joined
    assert "true peak" in errors_joined


@pytest.mark.parametrize(
    "extra_args",
    [
        ["--max-tp", "nan"],
        ["--min-lufs", "nan"],
        ["--max-lufs", "inf"],
        ["--min-lufs=-inf"],
        ["--max-tp=-inf"],
        ["--min-lufs", "-16.0", "--max-lufs", "-16.0"],
    ],
)
def test_video_limiares_nao_finitos_ou_iguais_retornam_exit_2(
    tmp_path: Path,
    capsys: pytest.CaptureFixture[str],
    extra_args: list[str],
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "clip.mp4"
    mp4.write_bytes(b"fake-mp4")

    rc = qa.main(["video", str(mp4), *extra_args, "--json"])
    assert rc == 2
    report = _strict_json_loads(capsys.readouterr().out)
    assert report["ok"] is False


def test_webp_trailing_bytes_falha(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    valid = _make_riff_webp([(b"VP8 ", _make_vp8_payload(320, 240))])
    img = tmp_path / "trailing.webp"
    img.write_bytes(valid + b"EXIFEXTRA")

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 1
    report = _strict_json_loads(capsys.readouterr().out)
    assert any("excedente" in err.lower() for err in report["results"][0]["errors"])


@pytest.mark.parametrize("bad_len", [9, 11])
def test_webp_vp8x_tamanho_diferente_de_10_falha(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], bad_len: int
) -> None:
    qa = _load_qa_media()
    vp8x_bad = (_make_vp8x_payload(320, 240) + b"\x00\x00")[:bad_len]
    data = _make_riff_webp(
        [
            (b"VP8X", vp8x_bad),
            (b"VP8 ", _make_vp8_payload(320, 240)),
        ]
    )
    img = tmp_path / f"vp8x_{bad_len}.webp"
    img.write_bytes(data)

    rc = qa.main(["webp", str(img), "--json"])
    assert rc == 1
    report = _strict_json_loads(capsys.readouterr().out)
    assert any("vp8x" in err.lower() for err in report["results"][0]["errors"])


def test_webp_vp8x_sem_imagem_falha_e_com_anmf_passa(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    qa = _load_qa_media()
    only_vp8x = _make_riff_webp([(b"VP8X", _make_vp8x_payload(640, 360))])
    img_empty = tmp_path / "sem_imagem.webp"
    img_empty.write_bytes(only_vp8x)

    rc_fail = qa.main(["webp", str(img_empty), "--json"])
    assert rc_fail == 1
    report_fail = _strict_json_loads(capsys.readouterr().out)
    assert any(
        "dados de imagem" in err.lower() for err in report_fail["results"][0]["errors"]
    )

    with_anmf = _make_riff_webp(
        [
            (b"VP8X", _make_vp8x_payload(640, 360, flags=0x02)),
            (b"ANMF", b"\x00" * 16),
        ]
    )
    img_anim = tmp_path / "animado.webp"
    img_anim.write_bytes(with_anmf)

    rc_ok = qa.main(["webp", str(img_anim), "--json"])
    assert rc_ok == 0
    report_ok = _strict_json_loads(capsys.readouterr().out)
    assert report_ok["ok"] is True


def test_ebur128_peak_em_dbtp_e_aceito(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    qa = _load_qa_media()
    stderr_dbtp = (
        "[Parsed_ebur128_0 @ 0x1] Summary:\n\n"
        "  Integrated loudness:\n"
        "    I:         -15.8 LUFS\n\n"
        "  True peak:\n"
        "    Peak:       -1.3 dBTP\n"
    )
    lufs, peak = qa.parse_ebur128_summary(stderr_dbtp)
    assert lufs == pytest.approx(-15.8)
    assert peak == pytest.approx(-1.3)

    mp4 = tmp_path / "dbtp.mp4"
    mp4.write_bytes(b"fake-mp4")
    _patch_video_subprocess(
        monkeypatch,
        ffprobe_stdout=_ffprobe_json(),
        ffmpeg_stderr=stderr_dbtp,
    )
    rc = qa.main(["video", str(mp4), "--json"])
    assert rc == 0
    report = _strict_json_loads(capsys.readouterr().out)
    assert report["ok"] is True
    assert report["results"][0]["details"]["true_peak_dbtp"] == pytest.approx(-1.3)


@pytest.mark.parametrize("filename", ["-evil.mp4", "http:clip.mp4"])
def test_video_caminho_relativo_perigoso_resolvido_para_absoluto_com_timeout(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
    filename: str,
) -> None:
    qa = _load_qa_media()
    monkeypatch.chdir(tmp_path)
    rel_path = Path(filename)
    rel_path.write_bytes(b"fake-mp4")
    expected_abs = str(rel_path.resolve())
    assert expected_abs.startswith("/")

    recorded: list[tuple[list[str], int | None]] = []

    def fake_run(
        cmd: list[str],
        **kwargs: Any,
    ) -> subprocess.CompletedProcess[str]:
        recorded.append((list(cmd), kwargs.get("timeout")))
        if cmd[0] == "ffprobe":
            return subprocess.CompletedProcess(cmd, 0, _ffprobe_json(), "")
        if cmd[0] == "ffmpeg":
            return subprocess.CompletedProcess(cmd, 0, "", _ebur128_stderr(-16.0, -1.5))
        raise AssertionError(f"Comando inesperado: {cmd}")

    monkeypatch.setattr(subprocess, "run", fake_run)

    res = qa.check_video_file(rel_path)
    assert res.ok is True
    assert res.path == filename
    assert len(recorded) == 2

    ffprobe_cmd, ffprobe_timeout = recorded[0]
    assert ffprobe_cmd[-1] == expected_abs
    assert ffprobe_timeout == 60

    ffmpeg_cmd, ffmpeg_timeout = recorded[1]
    input_idx = ffmpeg_cmd.index("-i") + 1
    assert ffmpeg_cmd[input_idx] == expected_abs
    assert ffmpeg_timeout == 180


def test_timeouts_ffprobe_ffmpeg_e_npx_retornam_falha_limpa(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    qa = _load_qa_media()
    mp4 = tmp_path / "slow.mp4"
    mp4.write_bytes(b"fake-mp4")

    # Timeout no ffprobe
    def timeout_ffprobe(
        cmd: list[str], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=kwargs["timeout"])

    monkeypatch.setattr(subprocess, "run", timeout_ffprobe)
    res_probe = qa.check_video_file(mp4)
    assert res_probe.ok is False
    assert any("timeout" in err.lower() for err in res_probe.errors)

    # Timeout no ffmpeg
    def timeout_ffmpeg(
        cmd: list[str], **kwargs: Any
    ) -> subprocess.CompletedProcess[str]:
        if cmd[0] == "ffprobe":
            return subprocess.CompletedProcess(cmd, 0, _ffprobe_json(), "")
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=kwargs["timeout"])

    monkeypatch.setattr(subprocess, "run", timeout_ffmpeg)
    res_ffmpeg = qa.check_video_file(mp4)
    assert res_ffmpeg.ok is False
    assert any("timeout" in err.lower() for err in res_ffmpeg.errors)

    # Timeout no npx (com limpeza de .hyperframes)
    tpl = tmp_path / "tpl_slow"
    tpl.mkdir()
    (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    def timeout_npx(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        assert kwargs.get("timeout") == 180
        (Path(kwargs["cwd"]) / ".hyperframes").mkdir(exist_ok=True)
        raise subprocess.TimeoutExpired(cmd=cmd, timeout=kwargs["timeout"])

    monkeypatch.setattr(subprocess, "run", timeout_npx)
    res_tpl = qa.check_template_dir(tpl)
    assert res_tpl.ok is False
    assert any("timeout" in err.lower() for err in res_tpl.errors)
    assert not (tpl / ".hyperframes").exists()


def test_template_falha_ao_remover_hyperframes_marca_erro(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    qa = _load_qa_media()
    tpl = tmp_path / "locked"
    tpl.mkdir()
    (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    def fake_run(cmd: list[str], **kwargs: Any) -> subprocess.CompletedProcess[str]:
        (Path(kwargs["cwd"]) / ".hyperframes").mkdir(exist_ok=True)
        return subprocess.CompletedProcess(cmd, 0, '{"ok": true, "errors": []}', "")

    def fail_rmtree(_path: Path) -> None:
        raise PermissionError("permissão negada")

    monkeypatch.setattr(subprocess, "run", fake_run)
    monkeypatch.setattr(shutil, "rmtree", fail_rmtree)

    res = qa.check_template_dir(tpl)
    assert res.ok is False
    assert any(".hyperframes" in err for err in res.errors)


def test_check_template_dir_valida_versao_diretamente(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    qa = _load_qa_media()
    tpl = tmp_path / "tpl"
    tpl.mkdir()
    (tpl / "index.html").write_text("<html></html>", encoding="utf-8")

    called = False

    def should_not_run(*_args: Any, **_kwargs: Any) -> subprocess.CompletedProcess[str]:
        nonlocal called
        called = True
        raise AssertionError("subprocess.run não deve ser chamado com versão inválida")

    monkeypatch.setattr(subprocess, "run", should_not_run)

    with pytest.raises(qa.TargetDiscoveryError, match="Versão do HyperFrames inválida"):
        qa.check_template_dir(tpl, hyperframes_version="0.10.43; rm -rf /")
    assert called is False


def test_display_path_relativo_no_cwd_e_sem_caminho_absoluto_fora(
    tmp_path: Path,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    qa = _load_qa_media()
    inside_dir = tmp_path / "proj"
    sub = inside_dir / "art"
    sub.mkdir(parents=True)
    inside_file = sub / "banner.webp"
    inside_file.write_bytes(_make_riff_webp([(b"VP8 ", _make_vp8_payload(64, 64))]))

    outside_file = tmp_path / "externo.webp"
    outside_file.write_bytes(_make_riff_webp([(b"VP8 ", _make_vp8_payload(64, 64))]))

    monkeypatch.chdir(inside_dir)

    res_in = qa.check_webp_file(inside_file)
    assert res_in.ok is True
    assert res_in.path == "art/banner.webp"

    res_out = qa.check_webp_file(outside_file)
    assert res_out.ok is True
    assert res_out.path == "externo.webp"
    assert not res_out.path.startswith("/")
