#!/usr/bin/env bash
# Pós-processamento determinístico local de imagem, vídeo, áudio e inspeção visual.
# Subcomandos:
#   webp <in> <out.webp> [max_width=1600] [max_bytes=204800]
#   video-master <in.mp4> <out.mp4>
#   video-web <in.mp4> <out.mp4> [max_width=1280]
#   normalize-video-audio <in.mp4> <out.mp4> [target_lufs=-16]
#   contact-sheet <in.mp4> <out.png> [cols=4] [rows=3]
set -euo pipefail

ACTIVE_TMP_DIR=""
cleanup_tmp() {
  if [[ -n ${ACTIVE_TMP_DIR:-} && -d $ACTIVE_TMP_DIR ]]; then
    rm -rf "$ACTIVE_TMP_DIR"
  fi
}
trap cleanup_tmp EXIT

die() {
  echo "postprocess_media: $*" >&2
  exit 1
}

need_cmd() {
  command -v "$1" >/dev/null 2>&1 || die "comando '$1' não encontrado no PATH"
}

validate_pos_int() {
  local name=$1 val=$2
  [[ $val =~ ^[1-9][0-9]*$ ]] || die "$name deve ser inteiro positivo, recebido: '$val'"
}

has_audio_stream() {
  local input=$1
  local streams
  streams=$(ffprobe -v error -select_streams a -show_entries stream=index -of csv=p=0 "$input")
  [[ -n $streams ]]
}

cmd_webp() {
  [[ $# -ge 2 && $# -le 4 ]] \
    || die "uso: $0 webp <in> <out.webp> [max_width=1600] [max_bytes=204800]"

  local input=$1
  local output=$2
  local max_width=${3:-1600}
  local max_bytes=${4:-204800}

  [[ -f $input ]] || die "arquivo não encontrado: $input"
  validate_pos_int "max_width" "$max_width"
  validate_pos_int "max_bytes" "$max_bytes"
  need_cmd magick
  need_cmd cwebp

  mkdir -p "$(dirname "$output")"
  ACTIVE_TMP_DIR=$(mktemp -d "$(dirname "$output")/.webp-tmp.XXXXXX")
  local tmp_dir=$ACTIVE_TMP_DIR

  local prepared="$tmp_dir/prepared.png"
  # Redução Lanczos apenas quando a largura excede max_width, removendo perfis/metadados.
  magick "$input" -strip -filter Lanczos -resize "${max_width}x>" "$prepared"

  local quality=85
  local out_tmp="$tmp_dir/out.webp"
  while (( quality >= 55 )); do
    cwebp -quiet -q "$quality" -m 6 -sharp_yuv -metadata none "$prepared" -o "$out_tmp"
    local bytes
    bytes=$(wc -c <"$out_tmp" | tr -d ' ')
    if (( bytes <= max_bytes )); then
      mv "$out_tmp" "$output"
      echo "webp: $output (${bytes} bytes, q=${quality})"
      return 0
    fi
    quality=$((quality - 2))
  done

  die "não foi possível comprimir $input para <= $max_bytes bytes mesmo em q=55"
}

cmd_video_master() {
  [[ $# -eq 2 ]] || die "uso: $0 video-master <in.mp4> <out.mp4>"
  local input=$1
  local output=$2

  [[ -f $input ]] || die "arquivo não encontrado: $input"
  need_cmd ffmpeg
  need_cmd ffprobe

  mkdir -p "$(dirname "$output")"
  ACTIVE_TMP_DIR=$(mktemp -d "$(dirname "$output")/.vmaster-tmp.XXXXXX")
  local tmp_dir=$ACTIVE_TMP_DIR
  local out_tmp="$tmp_dir/master.mp4"

  local -a audio_args
  if has_audio_stream "$input"; then
    audio_args=(-af "loudnorm=I=-16:TP=-1.5:LRA=7" -c:a aac -b:a 192k -ar 48000)
  else
    audio_args=(-an)
  fi

  ffmpeg -nostdin -y -loglevel error -i "$input" \
    -vf "scale=trunc(iw/2)*2:trunc(ih/2)*2:flags=lanczos,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv" \
    -c:v libx264 -preset slow -crf 18 -profile:v high -level 4.1 \
    -pix_fmt yuv420p \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv \
    "${audio_args[@]}" \
    -movflags +faststart \
    "$out_tmp"

  mv "$out_tmp" "$output"
  local bytes
  bytes=$(wc -c <"$output" | tr -d ' ')
  echo "video-master: $output (${bytes} bytes)"
}

cmd_video_web() {
  [[ $# -ge 2 && $# -le 3 ]] || die "uso: $0 video-web <in.mp4> <out.mp4> [max_width=1280]"
  local input=$1
  local output=$2
  local max_width=${3:-1280}

  [[ -f $input ]] || die "arquivo não encontrado: $input"
  validate_pos_int "max_width" "$max_width"
  need_cmd ffmpeg
  need_cmd ffprobe

  mkdir -p "$(dirname "$output")"
  ACTIVE_TMP_DIR=$(mktemp -d "$(dirname "$output")/.vweb-tmp.XXXXXX")
  local tmp_dir=$ACTIVE_TMP_DIR
  local out_tmp="$tmp_dir/web.mp4"

  local -a audio_args
  if has_audio_stream "$input"; then
    audio_args=(-af "loudnorm=I=-16:TP=-1.5:LRA=7" -c:a aac -b:a 128k -ar 48000)
  else
    audio_args=(-an)
  fi

  ffmpeg -nostdin -y -loglevel error -i "$input" \
    -vf "scale='min(${max_width},iw)':-2:flags=lanczos,scale=trunc(iw/2)*2:trunc(ih/2)*2,setparams=color_primaries=bt709:color_trc=bt709:colorspace=bt709:range=tv" \
    -c:v libx264 -preset medium -crf 24 -profile:v high -level 4.0 \
    -pix_fmt yuv420p \
    -colorspace bt709 -color_primaries bt709 -color_trc bt709 -color_range tv \
    "${audio_args[@]}" \
    -movflags +faststart \
    "$out_tmp"

  mv "$out_tmp" "$output"
  local bytes
  bytes=$(wc -c <"$output" | tr -d ' ')
  echo "video-web: $output (${bytes} bytes)"
}

cmd_normalize_video_audio() {
  [[ $# -ge 2 && $# -le 3 ]] \
    || die "uso: $0 normalize-video-audio <in.mp4> <out.mp4> [target_lufs=-16]"
  local input=$1
  local output=$2
  local target_lufs=${3:--16}

  [[ -f $input ]] || die "arquivo não encontrado: $input"
  [[ $target_lufs =~ ^-?[0-9]+(\.[0-9]+)?$ ]] \
    || die "target_lufs inválido: '$target_lufs'"
  need_cmd ffmpeg
  need_cmd ffprobe

  has_audio_stream "$input" || die "arquivo sem stream de áudio: $input"

  mkdir -p "$(dirname "$output")"
  ACTIVE_TMP_DIR=$(mktemp -d "$(dirname "$output")/.norm-tmp.XXXXXX")
  local tmp_dir=$ACTIVE_TMP_DIR
  local out_tmp="$tmp_dir/norm.mp4"

  ffmpeg -nostdin -y -loglevel error -i "$input" \
    -c:v copy \
    -af "loudnorm=I=${target_lufs}:TP=-1.5:LRA=7" \
    -c:a aac -b:a 192k -ar 48000 \
    -movflags +faststart \
    "$out_tmp"

  mv "$out_tmp" "$output"
  local bytes
  bytes=$(wc -c <"$output" | tr -d ' ')
  echo "normalize-video-audio: $output (${bytes} bytes, target=${target_lufs} LUFS)"
}

cmd_contact_sheet() {
  [[ $# -ge 2 && $# -le 4 ]] \
    || die "uso: $0 contact-sheet <in.mp4> <out.png> [cols=4] [rows=3]"
  local input=$1
  local output=$2
  local cols=${3:-4}
  local rows=${4:-3}

  [[ -f $input ]] || die "arquivo não encontrado: $input"
  validate_pos_int "cols" "$cols"
  validate_pos_int "rows" "$rows"
  need_cmd ffmpeg
  need_cmd ffprobe

  local duration
  duration=$(ffprobe -v error -show_entries format=duration -of default=noprint_wrappers=1:nokey=1 "$input")
  [[ -n $duration ]] || die "não foi possível ler duração de $input"

  local total_slots=$((cols * rows))
  local sample_fps
  sample_fps=$(python3 -c "import sys; d=max(float(sys.argv[1]), 0.5); n=int(sys.argv[2]); print(f'{n/d:.6f}')" "$duration" "$total_slots")

  mkdir -p "$(dirname "$output")"
  ACTIVE_TMP_DIR=$(mktemp -d "$(dirname "$output")/.sheet-tmp.XXXXXX")
  local tmp_dir=$ACTIVE_TMP_DIR
  local out_tmp="$tmp_dir/sheet.png"

  ffmpeg -nostdin -y -loglevel error -i "$input" \
    -vf "fps=${sample_fps},scale=480:-2:flags=lanczos,tile=${cols}x${rows}:padding=8:margin=8:color=0x0d1520" \
    -frames:v 1 \
    "$out_tmp"

  mv "$out_tmp" "$output"
  local bytes
  bytes=$(wc -c <"$output" | tr -d ' ')
  echo "contact-sheet: $output (${bytes} bytes, ${cols}x${rows})"
}

[[ $# -ge 1 ]] || die "uso: $0 <webp|video-master|video-web|normalize-video-audio|contact-sheet> ..."

subcmd=$1
shift
case "$subcmd" in
  webp) cmd_webp "$@" ;;
  video-master) cmd_video_master "$@" ;;
  video-web) cmd_video_web "$@" ;;
  normalize-video-audio) cmd_normalize_video_audio "$@" ;;
  contact-sheet) cmd_contact_sheet "$@" ;;
  *) die "subcomando desconhecido: '$subcmd'" ;;
esac
