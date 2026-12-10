#!/bin/sh
set -eu
cd "$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)"

# Read-only diagnostics do not install dependencies or start services.
for arg in "$@"; do
  case "$arg" in
    --help|-h|--check)
      if command -v node >/dev/null 2>&1; then exec node scripts/guided-setup.mjs "$@"; fi
      echo 'Install Node.js from https://nodejs.org/en/download and reopen this installer.' >&2
      exit 1 ;;
  esac
done

printf '\nWelcome to LeBoard. This installer will guide you through setup.\n'
guide_install() {
  printf '%s\n%s\n' "$1" "$2" >&2
  [ -t 0 ] && [ -t 1 ] || return 1
  printf 'Open the official download page? [Y/n/q] '
  IFS= read -r answer || return 1
  case "$answer" in
    q|Q) return 1 ;;
    n|N) ;;
    *) if command -v open >/dev/null 2>&1 && [ "$(uname -s)" = Darwin ]; then open "$2" || :
       elif command -v xdg-open >/dev/null 2>&1; then xdg-open "$2" >/dev/null 2>&1 || :; fi ;;
  esac
  printf 'After installing, press Enter to check again (q to quit): '
  IFS= read -r answer || return 1
  case "$answer" in q|Q) return 1 ;; esac
}

while ! command -v node >/dev/null 2>&1 || ! node -e 'const [major,minor]=process.versions.node.split(".").map(Number);process.exit(major>22||(major===22&&minor>=13)?0:1)' || ! command -v npm >/dev/null 2>&1; do
  guide_install 'Node.js 22.13+ and npm are required. Node 24 includes npm.' https://nodejs.org/en/download || exit 1
done

if ! node -e 'try { process.exit(require("t3/package.json").version === require("./package.json").dependencies.t3 ? 0 : 1); } catch { process.exit(1); }'; then
  echo 'Installing dependencies...'
  npm ci
fi

if [ ! -f dist/index.html ]; then
  echo 'Building LeBoard...'
  npm run build
fi

exec node scripts/guided-setup.mjs "$@"
