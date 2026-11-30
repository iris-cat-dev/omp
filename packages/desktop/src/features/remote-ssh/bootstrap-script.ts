export interface RemoteInstallScriptInput {
  token: string;
  backendVersion: string;
  nodeVersion: string;
  bundleHash: string;
  installNode: boolean;
  expectedServerId?: string;
  relayAddress?: string;
}

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'"'"'`)}'`;
}

export function buildRemoteInstallScript(input: RemoteInstallScriptInput): string {
  const token = input.token.replaceAll("-", "");
  if (
    !/^[a-z\d]+$/iu.test(token) ||
    !/^[a-z\d][a-z\d._+-]*$/iu.test(input.backendVersion) ||
    !/^\d+\.\d+\.\d+$/u.test(input.nodeVersion)
  ) {
    throw new Error("Invalid remote release name or Node.js version");
  }
  const relayArguments = input.relayAddress
    ? `--relay-address ${shellQuote(input.relayAddress)}`
    : "";

  return `#!/bin/sh
set -u
umask 077
TOKEN=${shellQuote(token)}
RUNTIME_ROOT="$HOME/.omp-desktop/remote-runtime"
UPLOAD="$RUNTIME_ROOT/uploads/$TOKEN"
RELEASES="$RUNTIME_ROOT/releases"
RELEASE_NAME=${shellQuote(`${input.backendVersion}-${token}`)}
RELEASE="$RELEASES/$RELEASE_NAME"
CURRENT="$RUNTIME_ROOT/current"
NODE_VERSION=${shellQuote(input.nodeVersion)}
NODE_HOME="$RUNTIME_ROOT/node/v$NODE_VERSION"
NODE="$NODE_HOME/bin/node"
PASEO_HOME="$HOME/.omp-desktop"
MANAGED="$RUNTIME_ROOT/managed.json"
LOCK="$RUNTIME_ROOT/.deployment-lock"
STAGED="$UPLOAD/staged"
broken_node="$UPLOAD/previous-node"
next_link="$RUNTIME_ROOT/.current-$TOKEN"
cli_path="node_modules/@omp-desktop/cli/bin/omp-desktop"
old_link=""
old_release=""
rollback_node="$NODE"
failure=""
lock_owned=0
upload_owned=0
node_ready=0
release_placed=0
switch_attempted=0
restore_daemon=0
new_start_attempted=0
committed=0

fail() {
  failure=$1
  exit 1
}

replace_current() {
  "$NODE" -e 'const fs = require("node:fs");
    const [target, temporary, current] = process.argv.slice(1);
    fs.symlinkSync(target, temporary);
    fs.renameSync(temporary, current);' "$1" "$next_link" "$CURRENT"
}

run_cli() {
  cli_node=$1
  shift
  PATH="\${cli_node%/*}:$PATH" "$cli_node" "$@"
}

start_daemon() {
  PATH="\${1%/*}:$PATH" PASEO_DESKTOP_MANAGED=1 "$1" "$2" daemon start --home "$PASEO_HOME" --listen 127.0.0.1:6770 --no-web-ui
}

finish() {
  status=$?
  trap - 0
  trap '' HUP INT TERM
  if [ "$committed" = 0 ] && [ "$lock_owned" = 1 ]; then
    if [ "$new_start_attempted" = 1 ]; then
      run_cli "$NODE" "$RELEASE/$cli_path" daemon stop --home "$PASEO_HOME" --force >/dev/null 2>&1 ||
        failure="$failure; failed to stop the new daemon"
    fi
    link_restored=1
    if [ "$switch_attempted" = 1 ]; then
      rm -f "$next_link"
      if [ -n "$old_link" ]; then
        if [ "$(readlink "$CURRENT")" != "$old_link" ]; then
          replace_current "$old_link" 2>/dev/null || link_restored=0
        fi
      elif [ -L "$CURRENT" ]; then
        rm -f "$CURRENT" || link_restored=0
      fi
    fi
    if [ "$link_restored" = 0 ]; then
      failure="$failure; failed to restore the previous backend link"
    elif [ "$restore_daemon" = 1 ] && [ -n "$old_release" ] && [ -f "$old_release/$cli_path" ]; then
      start_daemon "$rollback_node" "$old_release/$cli_path" >/dev/null 2>&1 ||
        failure="$failure; failed to restart the previous daemon"
    fi
    if [ "$release_placed" = 1 ] && [ "$link_restored" = 1 ]; then
      rm -rf "$RELEASE"
    fi
    if [ "$node_ready" = 0 ] && { [ -e "$broken_node" ] || [ -L "$broken_node" ]; }; then
      if ! rm -rf "$NODE_HOME" || ! mv "$broken_node" "$NODE_HOME"; then
        upload_owned=0
        failure="$failure; the previous Node.js copy is at $broken_node"
      fi
    fi
  fi
  if [ "$upload_owned" = 1 ]; then
    rm -rf "$UPLOAD"
  fi
  if [ "$lock_owned" = 1 ]; then
    rm -f "$next_link"
    rmdir "$LOCK"
  fi
  if [ "$status" != 0 ]; then
    encoded=$(printf '%s' "\${failure:-Remote installation failed}" | base64 | tr -d '\\n')
    printf '\\n__OMP_ERROR_${token}__%s\\n' "$encoded"
  elif [ "$committed" = 1 ]; then
    printf '\\n__OMP_RESULT_${token}__%s|%s\\n' "$encoded_pair" "$encoded_hostname"
  fi
  exit "$status"
}

trap finish 0
trap 'fail "Remote installation was interrupted"' HUP INT TERM

case "$(uname -s)-$(uname -m)" in
  Linux-x86_64) node_target="linux-x64" ;;
  Linux-aarch64|Linux-arm64) node_target="linux-arm64" ;;
  Darwin-x86_64) node_target="darwin-x64" ;;
  Darwin-arm64) node_target="darwin-arm64" ;;
  *) fail "Unsupported remote platform: $(uname -s) $(uname -m)" ;;
esac

for directory in "$RUNTIME_ROOT" "$RUNTIME_ROOT/node" "$RELEASES" "$RUNTIME_ROOT/uploads" "$UPLOAD"; do
  [ ! -L "$directory" ] || fail "Cannot deploy through a symlinked runtime directory"
done
[ -d "$UPLOAD" ] || fail "Remote upload directory is missing"
mkdir "$LOCK" 2>/dev/null || fail "Another remote deployment is in progress or the deployment lock is unavailable"
lock_owned=1
upload_owned=1
mkdir -p "$RUNTIME_ROOT/node" "$RELEASES" || fail "Cannot create runtime directory"

healthy_node() {
  [ -x "$1" ] &&
    actual_node=$("$1" -p 'process.versions.node + ":" + process.platform + "-" + process.arch' 2>/dev/null) &&
    [ "$actual_node" = "$2:$node_target" ]
}

# The local probe is advisory: a concurrent operation may have installed Node.
if ! healthy_node "$NODE" "$NODE_VERSION"; then
  [ -f "$UPLOAD/node.tar.gz" ] || fail ${shellQuote(
    input.installNode
      ? "The uploaded Node.js archive is missing"
      : "Managed Node.js is missing or unhealthy; retry with its archive",
  )}
  temporary="$UPLOAD/node"
  mkdir "$temporary" || fail "Cannot create Node staging directory"
  tar -xzf "$UPLOAD/node.tar.gz" -C "$temporary" || fail "Failed to extract Node.js"
  extracted="$temporary/node-v$NODE_VERSION-$node_target"
  [ -d "$extracted" ] && [ ! -L "$extracted" ] || fail "Uploaded Node.js has no platform directory"
  healthy_node "$extracted/bin/node" "$NODE_VERSION" ||
    fail "Uploaded Node.js does not match version $NODE_VERSION or platform $node_target"
  rm -rf "$extracted/include" "$extracted/share" || fail "Cannot trim the uploaded Node.js"
  if [ -e "$NODE_HOME" ] || [ -L "$NODE_HOME" ]; then
    mv "$NODE_HOME" "$broken_node" || fail "Cannot set aside the damaged Node.js installation"
  fi
  mv "$extracted" "$NODE_HOME" || fail "Cannot install the uploaded Node.js"
fi
healthy_node "$NODE" "$NODE_VERSION" || fail "Managed Node.js is missing or unhealthy"
node_ready=1

printf '\\n__OMP_PHASE_${token}__installing\\n'
mkdir "$STAGED" || fail "Cannot create backend staging directory"
tar -xzf "$UPLOAD/runtime.tar.gz" -C "$STAGED" --strip-components=1 || fail "Runtime archive extraction failed"
rm -f "$UPLOAD/runtime.tar.gz" "$UPLOAD/node.tar.gz"
SDK="$STAGED/node_modules/@oh-my-pi/pi-coding-agent"
[ -f "$SDK/package.json" ] || fail "Installed OMP SDK is missing"
[ -f "$STAGED/$cli_path" ] || fail "Installed backend CLI is missing"
PATH="$NODE_HOME/bin:$PATH" "$NODE" --input-type=module - "$SDK" "$UPLOAD" >"$UPLOAD/sdk-search-check.log" 2>&1 <<'OMP_SDK_SEARCH_CHECK' || fail "The remote runtime's OMP SDK does not support structured file search"
import { createRequire } from "node:module";
import fs from "node:fs/promises";
import path from "node:path";
const scratch = await fs.mkdtemp(path.join(process.argv[3], "sdk-search-check-"));
try {
  process.env.PI_NATIVES_DIR = path.join(scratch, "natives");
  const native = createRequire(path.join(process.argv[2], "package.json"))("@oh-my-pi/pi-natives");
  const probe = path.join(scratch, "content.txt");
  await fs.writeFile(probe, "needle needle");
  const result = await native.searchFiles({ path: probe, pattern: "needle", fixedStrings: true, maxMatches: 3 });
  const match = result.matches[0];
  if (result.totalMatches !== 2 || match?.ranges.length !== 2 || match.ranges[1].start !== 7) {
    throw new Error("OMP SDK structured file search returned an incompatible result");
  }
} finally {
  await fs.rm(scratch, { recursive: true, force: true });
}
OMP_SDK_SEARCH_CHECK

# Keep the exact old link for rollback and a normalized in-tree path for
# daemon commands and pruning, even when no daemon is running.
if [ -L "$CURRENT" ]; then
  old_link=$(readlink "$CURRENT") || fail "Cannot read the active backend link"
  old_release=$("$NODE" -e 'const path = require("node:path");
    const [root, releases, link] = process.argv.slice(1);
    const release = path.resolve(root, link);
    if (path.dirname(release) !== path.resolve(releases)) process.exit(1);
    process.stdout.write(release);' "$RUNTIME_ROOT" "$RELEASES" "$old_link") ||
    fail "The active backend link does not name a managed release"
  old_release="$RELEASES/\${old_release##*/}"
  [ ! -L "$old_release" ] || fail "The active backend points to a symlinked release"
elif [ -e "$CURRENT" ]; then
  fail "The active backend path is not a symlink"
fi
[ ! -e "$RELEASE" ] && [ ! -L "$RELEASE" ] && [ "$old_release" != "$RELEASE" ] ||
  fail "A backend release already exists for this deployment"

if [ -f "$MANAGED" ]; then
  old_node_version=$("$NODE" -e 'const x = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
    if (typeof x.nodeVersion === "string" && /^[0-9]+\\.[0-9]+\\.[0-9]+$/.test(x.nodeVersion)) {
      process.stdout.write(x.nodeVersion);
    }' "$MANAGED") || fail "Cannot read the previous deployment metadata"
  if [ -n "$old_node_version" ]; then
    old_node="$RUNTIME_ROOT/node/v$old_node_version/bin/node"
    if healthy_node "$old_node" "$old_node_version"; then
      rollback_node="$old_node"
    fi
  fi
fi

running_pid=$("$NODE" -e 'try {
  const { pid } = JSON.parse(require("node:fs").readFileSync(process.argv[1], "utf8"));
  if (Number.isSafeInteger(pid) && pid > 1) process.stdout.write(String(pid));
} catch {}' "$PASEO_HOME/omp-desktop.pid")
release_placed=1
mv "$STAGED" "$RELEASE" || fail "Failed to stage the backend release"

if [ -n "$running_pid" ] && kill -0 "$running_pid" 2>/dev/null; then
  [ -f "$MANAGED" ] && [ -n "$old_release" ] && [ -f "$old_release/$cli_path" ] ||
    fail "A daemon not managed by SSH deployment is already running"
  restore_daemon=1
  if ! run_cli "$rollback_node" "$old_release/$cli_path" daemon stop --home "$PASEO_HOME" --force >"$UPLOAD/stop.log" 2>&1; then
    stop_failure=$(tail -c 1024 "$UPLOAD/stop.log" | tr '\\n' ' ')
    fail "Failed to stop the existing managed daemon: \${stop_failure:-unknown stop error}"
  fi
fi

# rename(2) replaces the link itself, not the directory it points to.
switch_attempted=1
replace_current "$RELEASE" || fail "Failed to switch backend release"
restore_daemon=1
CLI="$CURRENT/$cli_path"

printf '\\n__OMP_PHASE_${token}__starting\\n'
new_start_attempted=1
start_daemon "$NODE" "$CLI" >/dev/null 2>&1 || fail "Failed to start the deployed daemon"

printf '\\n__OMP_PHASE_${token}__pairing\\n'
PAIR_ERROR="$UPLOAD/pair-error.log"
attempt=0
while ! run_cli "$NODE" "$CLI" daemon pair --home "$PASEO_HOME" --relay ${relayArguments} --json >"$UPLOAD/pair.json" 2>"$PAIR_ERROR"; do
  attempt=$((attempt + 1))
  if [ "$attempt" -ge 30 ]; then
    pair_failure=$(tail -c 1024 "$PAIR_ERROR" | tr '\\n' ' ')
    fail "The deployed daemon did not become ready: \${pair_failure:-unknown pairing error}"
  fi
  sleep 1
done

# Use the installed CLI's offer parser before committing the metadata.
"$NODE" --input-type=module - "$RELEASE/$cli_path" "$UPLOAD" "$MANAGED" ${shellQuote(input.expectedServerId ?? "")} ${shellQuote(input.backendVersion)} ${shellQuote(input.bundleHash)} "$NODE_VERSION" >"$UPLOAD/validated-pair.json" 2>"$PAIR_ERROR" <<'OMP_VERIFY_PAIR' || fail "Pairing result was invalid: $(tail -c 1024 "$PAIR_ERROR" | tr '\\n' ' ')"
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { pathToFileURL } from "node:url";
const [cli, staging, managed, expectedId, backendVersion, bundleHash, nodeVersion] = process.argv.slice(2);
try {
  // This code runs from stdin, outside the installed CLI's dependency tree.
  const protocol = createRequire(cli).resolve("@omp-desktop/protocol/connection-offer");
  const { parseConnectionOfferFromUrl } = await import(pathToFileURL(protocol).href);
  const { url } = JSON.parse(fs.readFileSync(path.join(staging, "pair.json"), "utf8"));
  if (typeof url !== "string" || !["https:", "http:"].includes(new URL(url).protocol)) {
    throw new Error("Pairing result has no valid URL");
  }
  const offer = parseConnectionOfferFromUrl(url);
  if (!offer) throw new Error("Pairing URL has no offer");
  const previousId = fs.existsSync(managed) ? JSON.parse(fs.readFileSync(managed, "utf8")).serverId : undefined;
  if ((expectedId && offer.serverId !== expectedId) || (previousId && offer.serverId !== previousId)) {
    throw new Error("The SSH target returned a different server ID than the managed host");
  }
  fs.writeFileSync(path.join(staging, "managed.json"), JSON.stringify({
    version: 3, serverId: offer.serverId, backendVersion, bundleHash, nodeVersion,
  }) + "\\n", { flag: "wx" });
  process.stdout.write(JSON.stringify({ url }) + "\\n");
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
OMP_VERIFY_PAIR
IFS= read -r pair_json <"$UPLOAD/validated-pair.json" || fail "Cannot read the validated pairing result"

hostname_value=$(hostname 2>/dev/null || uname -n) || fail "Cannot inspect the remote hostname"
[ -n "$hostname_value" ] || fail "The remote hostname is empty"
encoded_pair=$(printf '%s' "$pair_json" | base64 | tr -d '\\n')
encoded_hostname=$(printf '%s' "$hostname_value" | base64 | tr -d '\\n')
[ -n "$encoded_pair" ] && [ -n "$encoded_hostname" ] || fail "Cannot encode the pairing result"

# Ignore disconnect signals across the commit and the bookkeeping that follows.
trap '' HUP INT TERM
"$NODE" -e 'require("node:fs").renameSync(process.argv[1], process.argv[2])' "$UPLOAD/managed.json" "$MANAGED" ||
  fail "Failed to commit the deployment metadata"
committed=1
for previous in "$RELEASES"/*; do
  [ -d "$previous" ] && [ ! -L "$previous" ] || continue
  [ "$previous" = "$RELEASE" ] || [ "$previous" = "$old_release" ] || rm -rf "$previous"
done
exit 0
`;
}
