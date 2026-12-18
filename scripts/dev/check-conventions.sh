#!/usr/bin/env bash
# Repo conventions that no compiler checks. CI runs this on every push and
# pull request; run it locally the same way.
#   1. No tracked .rs, .ts, .js, .css or .html file over 1000 lines. Generated
#      code lives in target/ and is not tracked, so it is never counted.
#   2. No em-dash (U+2014) in the site (web/), the docs (docs/) or the
#      top-level Markdown files.
#
# Usage: scripts/dev/check-conventions.sh
set -euo pipefail

cd "$(git -C "$(dirname "$0")" rev-parse --show-toplevel)"
max_lines=1000
status=0

while IFS= read -r -d '' file; do
  [[ -f $file ]] || continue
  lines=$(wc -l <"$file")
  if ((lines > max_lines)); then
    echo "$file: $lines lines, over the $max_lines line limit; split it along a real seam" >&2
    status=1
  fi
done < <(git ls-files -z --cached --others --exclude-standard -- '*.rs' '*.ts' '*.js' '*.css' '*.html')

# The UTF-8 bytes of U+2014, so the match does not depend on the locale.
em_dash=$'\xe2\x80\x94'
if matches=$(git ls-files -z --cached --others --exclude-standard -- web live docs '*.md' ':(exclude).claude' |
  xargs -0 -r grep -n -F -- "$em_dash"); then
  echo "Em-dashes found; use a period, a colon or a comma instead:" >&2
  echo "$matches" >&2
  status=1
fi

exit "$status"
