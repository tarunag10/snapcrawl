#!/bin/sh
set -eu
# These constraints are also supplied by the installer; direct runs must
# still use the documented Docker resource and security flags.
umask 077
export SNAPCRAWL_CONTAINER=1
case "${1:-}" in
  self-test)
    exec timeout --signal=TERM --kill-after=5s 240s node --test /opt/snapcrawl/tests/vps-integration.test.js ;;
  mcp)
    shift
    exec timeout --signal=TERM --kill-after=5s 900s node /opt/snapcrawl/dist/mcp-server.js "$@" ;;
  *)
    exec timeout --signal=TERM --kill-after=5s 300s node /opt/snapcrawl/dist/snapcrawl.js "$@" ;;
esac
