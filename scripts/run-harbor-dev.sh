#!/bin/sh
set -eu

binary=$1
shift

# macOS uses the executable filename for the Dock name of an unbundled app.
dev_binary="$(dirname "$binary")/Harbor [DEV]"
if ! [ "$binary" -ef "$dev_binary" ]; then
  ln -f "$binary" "$dev_binary"
fi
exec "$dev_binary" "$@"
