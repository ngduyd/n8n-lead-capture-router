#!/usr/bin/env bash
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
OUT_DIR="$ROOT/demo"
TMP="$(mktemp -d)"
mkdir -p "$OUT_DIR"

mk_card() {
  local file="$1" text="$2" sub="$3"
  ffmpeg -y -f lavfi -i "color=c=#0f172a:s=1280x720:d=2" \
    -vf "drawtext=text='$text':fontcolor=white:fontsize=56:x=(w-text_w)/2:y=(h-text_h)/2-40,drawtext=text='$sub':fontcolor=#cbd5e1:fontsize=28:x=(w-text_w)/2:y=(h/2)+40" \
    -c:v libx264 -pix_fmt yuv420p "$TMP/$file" >/dev/null 2>&1
}

mk_card 01.mp4 "n8n Lead Capture Router" "validate + dedup + score + route + dead-letter"
mk_card 02.mp4 "hot.json -> 200" "route=hot  action=notify_sales"
mk_card 03.mp4 "warm.json -> 200" "route=warm  action=auto_reply"
mk_card 04.mp4 "duplicate.json -> 200" "duplicate=true  no double notify"
mk_card 05.mp4 "invalid.json -> 400" "validation error logged"

cat > "$TMP/list.txt" <<EOF
file '$TMP/01.mp4'
file '$TMP/02.mp4'
file '$TMP/03.mp4'
file '$TMP/04.mp4'
file '$TMP/05.mp4'
EOF

ffmpeg -y -f concat -safe 0 -i "$TMP/list.txt" -c copy "$OUT_DIR/demo.mp4" >/dev/null 2>&1
echo "Wrote $OUT_DIR/demo.mp4"
