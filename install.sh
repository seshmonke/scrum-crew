#!/usr/bin/env bash
set -euo pipefail

TARGET=""
WITH_SCAFFOLD=0
POSITIONAL=0

usage() {
  echo "Usage: install.sh [target] [--with-scaffold]"
}

for arg in "$@"; do
  case "$arg" in
    --with-scaffold) WITH_SCAFFOLD=1 ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      ;;
    -*)
      echo "install.sh: unknown option: $arg" >&2
      usage >&2
      exit 2
      ;;
    *)
      if [ "$POSITIONAL" -gt 0 ]; then
        echo "install.sh: unexpected argument: $arg" >&2
        usage >&2
        exit 2
      fi
      TARGET="$arg"
      POSITIONAL=1
      ;;
  esac
done

TARGET="${TARGET:-.}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE="$ROOT/.opencode"
DESTINATION="$TARGET/.opencode"

mkdir -p "$TARGET"
TARGET="$(cd "$TARGET" && pwd)"

mkdir -p "$DESTINATION/agents"
cp -R "$SOURCE/agents/." "$DESTINATION/agents/"

SKILL_SOURCE="$SOURCE/skills/scrum-crew"
SKILL_DESTINATION="$DESTINATION/skills/scrum-crew"
mkdir -p "$SKILL_DESTINATION/runtime"
for item in SKILL.md VERSION; do
  cp "$SKILL_SOURCE/$item" "$SKILL_DESTINATION/$item"
done
for item in references assets scripts; do
  cp -R "$SKILL_SOURCE/$item" "$SKILL_DESTINATION/$item"
done
for item in package.json tsconfig.json README.md src ui; do
  cp -R "$SKILL_SOURCE/runtime/$item" "$SKILL_DESTINATION/runtime/$item"
done

echo "Installed skill: $DESTINATION/skills/scrum-crew"
echo "Installed agents: $DESTINATION/agents"

if [ -d "$DESTINATION/skills/sprint-crew" ]; then
  echo ""
  echo "Warning: old skill found: $DESTINATION/skills/sprint-crew"
  echo "Remove it to avoid two versions of the skill."
fi

if [ "$WITH_SCAFFOLD" -eq 1 ]; then
  cd "$ROOT/template"
  find . -type f -print0 | while IFS= read -r -d '' file; do
    relative="${file#./}"
    destination="$TARGET/$relative"
    mkdir -p "$(dirname "$destination")"
    if [ -e "$destination" ]; then
      echo "skip (exists): $relative"
    else
      cp "$file" "$destination"
      echo "created: $relative"
    fi
  done
fi

echo ""
echo "Next:"
echo "  cd \"$TARGET\""
echo "  openspec init --tools opencode --scope project"
echo "  then in OpenCode: initialize the project via scrum-crew"

if ! command -v openspec >/dev/null 2>&1; then
  echo ""
  echo "Warning: openspec is not in PATH."
  echo "Install: curl -fsSL https://openspec.dev/cli/install.sh | sh"
fi
