#!/usr/bin/env bash
# Keeps the dashboard running on a computer that is always on (docs/always-on.md): starts it, and
# starts it again when it has ended by itself. Ctrl+C ends it for good.
cd "$(dirname "$(readlink -f "$0")")/.." || exit 1

if curl -s -o /dev/null -m 5 "http://127.0.0.1:${CLIPPER_PORT:-4517}/"; then
  echo "The dashboard is running already, in another window. Nothing to do here."
  exit 0
fi

stopped=
trap 'stopped=1' INT TERM
while true; do
  npm run dashboard
  [ -n "$stopped" ] && break
  echo
  echo "$(date '+%d.%m %H:%M:%S')  The dashboard ended by itself. It starts again in ${CLIPPER_AGAIN:-20} seconds; press Ctrl+C to stop."
  sleep "${CLIPPER_AGAIN:-20}"
  [ -n "$stopped" ] && break
done
echo "Stopped."
