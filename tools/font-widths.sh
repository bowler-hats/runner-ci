#!/usr/bin/env bash
# Widths of one sample text in Chrome for the CSS generic families, as the rendering checks of served repositories
# measure them: on this host, or in a runner image when one is given. Chrome itself measures (canvas), so metric aliases
# (Arial -> Liberation Sans) and system-ui count as in a job, which fc-match alone does not show.
# Usage: tools/font-widths.sh [runner image]   Output: monospace=W sans-serif=W serif=W system-ui=W (px, 2 decimals)
set -euo pipefail
page='<!doctype html><body><script>
const c = document.createElement("canvas").getContext("2d");
document.body.textContent = ["monospace", "sans-serif", "serif", "system-ui"].map((f) => {
  c.font = "11px " + f; return f + "=" + c.measureText("Sample 0123456789 x").width.toFixed(2);
}).join(" ");
</script>'
url="data:text/html;base64,$(printf '%s' "$page" | base64 -w0)"
args=(--headless --no-sandbox --disable-gpu --no-first-run --dump-dom "$url")
if [ -n "${1:-}" ]; then
  out=$(docker run --rm --network none --entrypoint google-chrome "$1" "${args[@]}" 2>/dev/null)
else
  out=$(google-chrome "${args[@]}" 2>/dev/null)
fi
# The dumped DOM: keep the body text only.
sed -n 's/.*<body>\(monospace=[^<]*\)<.*/\1/p' <<<"$out" | head -n 1 | grep . || { echo "no measurement from Chrome" >&2; exit 1; }
