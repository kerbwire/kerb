#!/usr/bin/env bash
set -euo pipefail

usage() {
  echo 'Usage: bash scripts/release.sh build IMAGE_REPO [GIT_REF]' >&2
  echo '       bash scripts/release.sh start IMAGE COMMIT ENV_FILE NETWORK [ORIGIN_PORT]' >&2
  echo 'Build requires a Git checkout; for a source tarball use the Dockerfile build command in docs/DEPLOY.md.' >&2
  exit 1
}

fail() { echo "release: $*" >&2; exit 1; }

# Check both the image metadata and the runtime-readable stamp, without a network or credentials.
check_image() {
  local image=$1 commit=$2 platform user revision
  platform=$(docker image inspect --format '{{.Os}}/{{.Architecture}}' "$image")
  user=$(docker image inspect --format '{{.Config.User}}' "$image")
  revision=$(docker image inspect --format '{{index .Config.Labels "org.opencontainers.image.revision"}}' "$image")
  [[ $platform == linux/amd64 ]] || fail 'Image must be linux/amd64'
  [[ -n $user && $user != root && $user != root:* && $user != 0 && $user != 0:* ]] || fail 'Image must declare a non-root user'
  [[ $revision == "$commit" ]] || fail 'Image revision does not match commit'
  docker run --rm --pull=never --platform linux/amd64 --network none --read-only --entrypoint bun \
    -e "EXPECTED_COMMIT=$commit" "$image" --no-env-file -e '
      const stamp = await Bun.file("/app/.release-commit").text();
      await Bun.file("/app/package.json").json();
      await Bun.file("/app/bunfig.toml").text();
      if (process.getuid() === 0 || stamp.trim() !== process.env.EXPECTED_COMMIT) process.exit(1);
    ' || fail 'Image stamp, permissions or effective user is invalid'
}

case ${1-} in
  build)
    [[ $# -ge 2 && $# -le 3 ]] || usage
    repo=$2
    [[ $repo =~ ^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$ ]] || fail 'Invalid image repository'
    root=$(git rev-parse --show-toplevel) || fail 'Build requires a Git checkout'
    commit=$(git -C "$root" rev-parse --verify --end-of-options "${3:-HEAD}^{commit}") || fail 'Invalid Git ref'
    [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail 'Expected a full SHA-1 Git commit'
    release_dir=$(mktemp -d)
    trap 'rm -rf -- "$release_dir"' EXIT
    git -C "$root" archive "$commit" | tar -x -C "$release_dir"
    tag="$repo:$commit"
    docker buildx build --platform linux/amd64 --load --build-arg "KERB_COMMIT=$commit" -t "$tag" "$release_dir"
    image_id=$(docker image inspect --format '{{.Id}}' "$tag")
    [[ $image_id =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'Invalid built image ID'
    check_image "$image_id" "$commit"
    printf 'Built %s\nImage ID: %s\nCommit: %s\n' "$tag" "$image_id" "$commit"
    ;;
  start)
    [[ $# -ge 5 && $# -le 6 ]] || usage
    image=$2 commit=$3 env_file=$4 network=$5 port=${6:-8787}
    [[ $image =~ ^sha256:[0-9a-f]{64}$ || $image =~ ^[a-zA-Z0-9][a-zA-Z0-9._:/-]*@sha256:[0-9a-f]{64}$ ]] || fail 'Use a full local image ID or immutable repository digest'
    [[ $commit =~ ^[0-9a-f]{40}$ ]] || fail 'Expected a full SHA-1 Git commit'
    [[ -f $env_file && -r $env_file ]] || fail 'Environment file is not readable'
    [[ $network =~ ^[a-zA-Z0-9][a-zA-Z0-9_.-]*$ ]] || fail 'Invalid network name'
    [[ $port =~ ^[1-9][0-9]{0,4}$ ]] && (( 10#$port <= 65535 )) || fail 'Invalid origin port'
    driver=$(docker network inspect --format '{{.Driver}}' "$network") || fail 'Network not found'
    [[ $driver != host && $driver != null ]] || fail 'Network must support private port publishing'
    image_id=$(docker image inspect --format '{{.Id}}' "$image") || fail 'Image is not preloaded'
    [[ $image_id =~ ^sha256:[0-9a-f]{64}$ ]] || fail 'Invalid local image ID'
    check_image "$image_id" "$commit"
    name="kerb-data-$port"
    container=''
    cleanup() {
      if [[ -n $container ]]; then
        docker rm -f "$container" >/dev/null || echo "release: Could not remove new container $container" >&2
      fi
    }
    trap cleanup EXIT
    trap 'exit 1' INT TERM
    container=$(docker create --pull=never --platform linux/amd64 --name "$name" --network "$network" \
      -p "127.0.0.1:$port:8787" --env-file "$env_file" \
      -e NODE_ENV=production -e TRUST_GEO_HEADER=true -e DATA_ONLY=true \
      -e ROUTING_ENABLED=false -e TESTER_MODE=false -e PORT=8787 "$image_id")
    docker start "$container" >/dev/null
    healthy=false
    for ((attempt=0; attempt<30; attempt++)); do
      if docker exec -e "EXPECTED_COMMIT=$commit" "$container" bun --no-env-file -e '
        try {
          const response = await fetch("http://127.0.0.1:8787/v1/health", {signal: AbortSignal.timeout(1000)});
          const health = await response.json();
          if (!response.ok || health.ok !== true || health.chainId !== 4663 || health.mode !== "data" || health.commit !== process.env.EXPECTED_COMMIT || health.receiptSigner !== null) process.exit(1);
        } catch { process.exit(1); }
      ' >/dev/null 2>&1; then
        healthy=true
        break
      fi
      [[ $(docker inspect --format '{{.State.Running}}' "$container") == true ]] || break
      sleep 2
    done
    [[ $healthy == true ]] || fail 'Container did not become healthy with the expected data profile'
    docker update --restart unless-stopped "$container" >/dev/null
    trap - EXIT INT TERM
    printf 'Running %s\nContainer ID: %s\nImage ID: %s\nCommit: %s\nNetwork: %s\nOrigin: http://127.0.0.1:%s\n' \
      "$name" "$container" "$image_id" "$commit" "$network" "$port"
    ;;
  *) usage ;;
esac
