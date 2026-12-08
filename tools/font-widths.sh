#!/usr/bin/env bash
# Widths of one sample text in Chrome (Chromium in the runner image) for the CSS generic families, as the rendering checks of served repositories
# measure them: on this host, or in a runner image when one is given. Chrome itself measures (canvas), so metric aliases
# (Arial -> Liberation Sans) and system-ui count as in a job, which fc-match alone does not show.
# Usage: tools/font-widths.sh [runner image]
# Output: monospace=W bold-monospace=W sans-serif=W serif=W system-ui=W chrome=VERSION (px, 2 decimals; the Chrome version
# is for diagnosis only, never compared)
set -euo pipefail
page='<!doctype html><body><script>
const c = document.createElement("canvas").getContext("2d");
const fonts = [["monospace", "11px monospace"], ["bold-monospace", "bold 11px monospace"], ["sans-serif", "11px sans-serif"],
  ["serif", "11px serif"], ["system-ui", "11px system-ui"]];
document.body.textContent = fonts.map(([k, f]) => { c.font = f; return k + "=" + c.measureText("Sample 0123456789 x").width.toFixed(2); })
  .join(" ");
</script>'
url="data:text/html;base64,$(printf '%s' "$page" | base64 -w0)"
args=(--headless --no-sandbox --disable-gpu --no-first-run --dump-dom "$url")
# In a runner image, the browser the jobs launch (CHROME, Chromium); on a host, its Google Chrome (or CHROME when set).
chrome() {
  if [ -n "$image" ]; then docker run --rm --network none --entrypoint sh "$image" -c 'exec "${CHROME:-google-chrome}" "$@"' sh "$@"
  else "${CHROME:-google-chrome}" "$@"; fi
}
image=${1:-}
out=$(chrome "${args[@]}" 2>/dev/null)
version=$(chrome --version 2>/dev/null | grep -oE '[0-9]+(\.[0-9]+)+' | head -n 1 || true)
# The dumped DOM: keep the body text only.
w=$(sed -n 's/.*<body>\(monospace=[^<]*\)<.*/\1/p' <<<"$out" | head -n 1)
[ -n "$w" ] || { echo "no measurement from Chrome" >&2; exit 1; }
echo "$w chrome=${version:-unknown}"
