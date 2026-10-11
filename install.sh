#!/usr/bin/env bash
# Pasang server MCP pen-to-figma dan daftarkan ke Claude Code (scope user).
set -euo pipefail
DIR="$(cd "$(dirname "$0")" && pwd)"

if ! command -v node >/dev/null 2>&1; then
  echo "Node.js belum terpasang. Pasang dulu (misalnya: brew install node), lalu ulangi." >&2
  exit 1
fi

NODE_BIN="$(command -v node)"

echo "→ npm install (server)"
(cd "$DIR/server" && npm install --omit=dev --no-audit --no-fund)

if command -v claude >/dev/null 2>&1; then
  echo "→ Mendaftarkan server MCP 'pen-to-figma' ke Claude Code"
  claude mcp remove pen-to-figma -s user >/dev/null 2>&1 || true
  claude mcp add -s user pen-to-figma -- "$NODE_BIN" "$DIR/server/server.mjs"
  claude mcp list 2>/dev/null | grep pen-to-figma || echo "Peringatan: pen-to-figma belum terlihat di 'claude mcp list'."
else
  echo "Perintah 'claude' tidak ditemukan. Daftarkan manual (atau minta sesi Claude Code menjalankannya):"
  echo "  claude mcp add -s user pen-to-figma -- \"$NODE_BIN\" \"$DIR/server/server.mjs\""
fi

cat <<EOF

Selesai. Langkah berikutnya:
  1. Figma desktop → Plugins → Development → Import plugin from manifest…
     pilih: $DIR/plugin/manifest.json
  2. Buka file Figma tujuan, jalankan Plugins → Development → Pen to Figma (biarkan panel terbuka)
  3. Mulai sesi Claude Code baru, lalu minta: "impor <id> dari <file .pen> ke Figma"
EOF
