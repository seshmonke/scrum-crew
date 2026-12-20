#!/usr/bin/env bash
set -euo pipefail

TARGET=""
WITH_SCAFFOLD=0
POSITIONAL=0
END_OPTIONS=0

usage() {
  echo "Usage: install.sh [target] [--with-scaffold]"
}

for arg in "$@"; do
  if [ "$END_OPTIONS" -eq 1 ]; then
    if [ "$POSITIONAL" -gt 0 ]; then
      echo "install.sh: unexpected argument: $arg" >&2
      usage >&2
      exit 2
    fi
    TARGET="$arg"
    POSITIONAL=1
    continue
  fi
  case "$arg" in
    --with-scaffold) WITH_SCAFFOLD=1 ;;
    -h|--help)
      usage
      exit 0
      ;;
    --)
      END_OPTIONS=1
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

if ! command -v node >/dev/null 2>&1; then
  echo "install.sh: Node.js 26+ is required for scrum-crew" >&2
  exit 1
fi
NODE_MAJOR="$(node -p "Number(process.versions.node.split('.')[0])" 2>/dev/null || echo 0)"
if [ "${NODE_MAJOR:-0}" -lt 26 ]; then
  echo "install.sh: Node.js 26+ is required (found $(node --version 2>/dev/null || echo unknown))" >&2
  exit 1
fi

TARGET="${TARGET:-.}"
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
SOURCE="$ROOT/.opencode"

mkdir -p -- "$TARGET"
TARGET="$(cd -- "$TARGET" && pwd)"
DESTINATION="$TARGET/.opencode"

STAGE="$(mktemp -d "${TMPDIR:-/tmp}/scrum-crew-stage.XXXXXX")"
OLD_MANIFEST="$(mktemp "${TMPDIR:-/tmp}/scrum-crew-old-manifest.XXXXXX")"
cleanup() {
  rm -rf "$STAGE" "$OLD_MANIFEST"
}
trap cleanup EXIT

STAGE_OPENCODE="$STAGE/.opencode"
STAGE_SKILL="$STAGE_OPENCODE/skills/scrum-crew"
mkdir -p "$STAGE_OPENCODE/agents" "$STAGE_SKILL/runtime"
cp -R "$SOURCE/agents/." "$STAGE_OPENCODE/agents/"
for item in SKILL.md VERSION; do
  cp "$SOURCE/skills/scrum-crew/$item" "$STAGE_SKILL/$item"
done
for item in references assets scripts; do
  cp -R "$SOURCE/skills/scrum-crew/$item" "$STAGE_SKILL/$item"
done
for item in package.json tsconfig.json README.md src ui; do
  cp -R "$SOURCE/skills/scrum-crew/runtime/$item" "$STAGE_SKILL/runtime/$item"
done
(
  cd "$STAGE"
  find .opencode -type f -print | LC_ALL=C sort
) > "$STAGE_SKILL/INSTALL_MANIFEST"

if [ -d "$DESTINATION/agents" ] || [ -d "$DESTINATION/skills/scrum-crew" ]; then
  TIMESTAMP="$(date +%Y%m%d-%H%M%S)-$$"
  BACKUP="$DESTINATION/backup-$TIMESTAMP"
  mkdir -p "$BACKUP"
  if [ -d "$DESTINATION/agents" ]; then
    cp -R "$DESTINATION/agents" "$BACKUP/agents"
  fi
  if [ -d "$DESTINATION/skills/scrum-crew" ]; then
    mkdir -p "$BACKUP/skills"
    cp -R "$DESTINATION/skills/scrum-crew" "$BACKUP/skills/scrum-crew"
    if [ -f "$DESTINATION/skills/scrum-crew/INSTALL_MANIFEST" ]; then
      cp "$DESTINATION/skills/scrum-crew/INSTALL_MANIFEST" "$OLD_MANIFEST"
    fi
  fi
  echo "Backup: $BACKUP"
fi

mkdir -p "$DESTINATION"
cp -R "$STAGE_OPENCODE/." "$DESTINATION/"

if [ -s "$OLD_MANIFEST" ]; then
  NEW_MANIFEST="$DESTINATION/skills/scrum-crew/INSTALL_MANIFEST"
  while IFS= read -r relative; do
    [ -n "$relative" ] || continue
    case "$relative" in
      /*|*..*) continue ;;
    esac
    if ! grep -Fxq "$relative" "$NEW_MANIFEST"; then
      stale="$TARGET/$relative"
      if [ -f "$stale" ]; then
        rm -f "$stale"
        echo "removed stale: $relative"
      fi
    fi
  done < "$OLD_MANIFEST"
fi

for stale_item in legacy runtime/test runtime/examples runtime/node_modules; do
  stale_path="$DESTINATION/skills/scrum-crew/$stale_item"
  if [ -e "$stale_path" ]; then
    rm -rf "$stale_path"
    echo "removed stale: .opencode/skills/scrum-crew/$stale_item"
  fi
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

if ! command -v opencode >/dev/null 2>&1; then
  echo ""
  echo "Warning: opencode is not in PATH."
fi
if ! command -v openspec >/dev/null 2>&1; then
  echo ""
  echo "Warning: openspec is not in PATH."
  echo "Install: curl -fsSL https://openspec.dev/cli/install.sh | sh"
fi
