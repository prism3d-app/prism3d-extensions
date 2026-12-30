#!/bin/sh
# Tools for developing this repository on a Delta Cloud Runner (Debian 12, x86-64).
# .agents/setup runs this before each task; installs are skipped once complete.
set -eu

# Change nothing anywhere else: not on a contributor's machine or a Personal Runner.
# Cloud Runners are E2B sandboxes.
command -v apt-get >/dev/null && command -v sudo >/dev/null || exit 0
[ -e /.e2b ] && [ "$(uname -m)" = x86_64 ] || exit 0
grep -qx 'VERSION_CODENAME=bookworm' /etc/os-release || exit 0

# Keep these in step with CI.
bun=1.4.4
uv=0.14.0
debian_snapshot=20261228T000000Z

debian_packages="
    ca-certificates curl python3 unzip xz-utils fonts-freefont-ttf fonts-ipafont-gothic fonts-liberation
    fonts-noto-color-emoji fonts-tlwg-loma-otf fonts-unifont fonts-wqy-zenhei libasound2
    libatk-bridge2.0-0 libatk1.0-0 libatspi2.0-0 libcairo2 libcups2 libdbus-1-3 libdrm2
    libfontconfig1 libfreetype6 libgbm1 libglib2.0-0 libnspr4 libnss3 libpango-1.0-0 libx11-6
    libxcb1 libxcomposite1 libxdamage1 libxext6 libxfixes3 libxkbcommon0 libxrandr2 xfonts-scalable
    xvfb
"

fetch() { # url sha256 file
    curl -fsSL --retry 3 -o "$3" "$1"
    echo "$2  $3" | sha256sum -c - >/dev/null
}

apt_snapshot() {
    # Resolve from the snapshot only, leaving the machine's own apt sources alone.
    sudo env DEBIAN_FRONTEND=noninteractive apt-get -qq \
        -o "Dir::Etc::sourcelist=$tmp/snapshot.list" -o Dir::Etc::sourceparts=- \
        -o "Dir::State::lists=$tmp/lists" -o Acquire::Check-Valid-Until=false -o Acquire::Retries=3 "$@"
}

install_packages() {
    archive=http://snapshot.debian.org/archive
    key=/usr/share/keyrings/debian-archive-keyring.gpg
    printf 'deb [signed-by=%s] %s/%s/%s %s main\n' \
        "$key" "$archive" debian "$debian_snapshot" bookworm \
        "$key" "$archive" debian "$debian_snapshot" bookworm-updates \
        "$key" "$archive" debian-security "$debian_snapshot" bookworm-security >"$tmp/snapshot.list"
    # apt downloads as its own user, which needs to reach the list directory.
    chmod 755 "$tmp"
    mkdir -p "$tmp/lists/partial"
    # shellcheck disable=SC2086 # one package per word
    set -- $debian_packages
    apt_snapshot update
    apt_snapshot install -y --no-install-recommends "$@" >/dev/null
}

install_bun() {
    fetch "https://github.com/oven-sh/bun/releases/download/bun-v$bun/bun-linux-x64.zip" \
        bf8ccbfb2b0b80159e0f9a6d15c55317add8077534dbc6130a3edb52fccb395c "$tmp/bun.zip"
    unzip -q "$tmp/bun.zip" -d "$tmp"
    sudo install -m 0755 "$tmp/bun-linux-x64/bun" /usr/local/bin/bun
    sudo ln -sf bun /usr/local/bin/bunx
}

install_repowise() {
    fetch "https://github.com/astral-sh/uv/releases/download/$uv/uv-x86_64-unknown-linux-gnu.tar.gz" \
        5ef099434875a9c9178db4c6d058b829f9b0619aaf9258ee38dec848acc216b9 "$tmp/uv.tar.gz"
    tar -xzf "$tmp/uv.tar.gz" -C "$tmp" --strip-components=1 uv-x86_64-unknown-linux-gnu/uv
    venv=$HOME/.local/share/prism3d-extensions-repowise
    "$tmp/uv" venv --quiet --clear --python /usr/bin/python3 "$venv"
    "$tmp/uv" pip sync --quiet --python "$venv/bin/python" --require-hashes --only-binary :all: "$lock"
    sudo ln -sf "$venv/bin/repowise" /usr/local/bin/repowise
}

# A change to this script or the lock reinstalls on an existing snapshot.
lock=$(dirname "$0")/repowise-requirements.txt
stamp=/var/lib/agent-tools/$(cat "$0" "$lock" | sha256sum | cut -d' ' -f1)
if [ ! -e "$stamp" ]; then
    tmp=$(mktemp -d)
    trap 'sudo rm -rf "$tmp"' EXIT
    install_packages
    install_bun
    install_repowise
    sudo mkdir -p "${stamp%/*}"
    sudo touch "$stamp"
fi
