#!/bin/bash
# Checks the entrypoint contract with a generated fixture and fake hvigor only.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
scratch="$(mktemp -d /tmp/harmony-recipe-fixture.XXXXXXXX)"
trap 'rm -rf -- "$scratch"' EXIT
mkdir -p "$scratch/source/entry/src/main" "$scratch/output" "$scratch/tools/tools/hvigor/bin" \
  "$scratch/tools/sdk/default/openharmony" "$scratch/cache/hvigor-home" "$scratch/bin"
printf 'offline cache\n' > "$scratch/cache/hvigor-home/fixture"
printf '{}\n' > "$scratch/source/entry/src/main/module.json5"
printf '// controlled fixture\n' > "$scratch/tools/tools/hvigor/bin/hvigorw.js"
cat > "$scratch/bin/node" <<'FAKE_NODE'
#!/bin/sh
set -eu
test "$1" = "$HARMONY_TOOL_HOME/tools/hvigor/bin/hvigorw.js"
test "$(cat "$HOME/.hvigor/fixture")" = 'offline cache'
mkdir -p entry/build/default/outputs/default
printf 'controlled fixture HAP\n' > entry/build/default/outputs/default/entry-default-unsigned.hap
FAKE_NODE
chmod 0700 "$scratch/bin/node"
PATH="$scratch/bin:$PATH" HARMONY_TOOL_HOME="$scratch/tools" HARMONY_CACHE_HOME="$scratch/cache" \
  bash "$here/build" "$scratch/source" "$scratch/output" >/dev/null
test "$(cat "$scratch/output/entry-default-unsigned.hap")" = 'controlled fixture HAP'
ln -s /etc/passwd "$scratch/source/entry/src/main/external-link"
if PATH="$scratch/bin:$PATH" HARMONY_TOOL_HOME="$scratch/tools" HARMONY_CACHE_HOME="$scratch/cache" \
    bash "$here/build" "$scratch/source" "$scratch/output" >/dev/null 2>&1; then
  echo 'symlink rejection failed' >&2
  exit 1
fi
printf 'fixture entrypoint and source gate passed\n'
