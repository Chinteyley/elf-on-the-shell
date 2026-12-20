#!/usr/bin/env bash
# One-time setup on a Linux host (Ubuntu 24.04 tested) that runs both the OpenShell gateway
# and the OpenClaw Gateway. Prereqs: Docker Engine, OpenShell (gateway registered and
# `openshell status` connected), OpenClaw (`openclaw --version`), and a GitHub token in GH_TOKEN.
#
#   GH_TOKEN=... ELF_MODEL_BASE_URL=https://.../v1 ELF_MODEL_API_KEY=... scripts/setup.sh
set -euo pipefail
cd "$(dirname "$0")/.."
: "${GH_TOKEN:?export a GitHub token scoped to your demo repo}"
: "${ELF_MODEL_BASE_URL:?export an OpenAI-compatible base URL (with /v1)}"
: "${ELF_MODEL_API_KEY:?export the model API key}"

# 1. Policies live outside any agent workspace, owned by the operator, not writable by others.
install -d -m 700 ~/elf
install -m 644 policy/elf-contract.yaml policy/north-pole-boundary.yaml ~/elf/

# 2. Santa signs the contract before anything runs: it must provably stay inside the boundary.
openshell-prover check ~/elf/elf-contract.yaml --boundary ~/elf/north-pole-boundary.yaml

# 3. The elf's workbench image.
docker build -t elf-workshop:1 image/

# 4. The GitHub credential lives in OpenShell; the sandbox only ever sees a placeholder.
openshell profile import -f providers/github-toy-factory.yaml
openshell provider create --name toy-factory-gh --type github-toy-factory --credential GH_TOKEN

# 5. OpenClaw: OpenShell sandbox backend, the Elf on the Shell plugin, the night-shift skill.
openclaw plugins install @openclaw/openshell-sandbox
(cd plugin && npm ci && npm run plugin:build)
openclaw plugins install ./plugin --force --accept-capabilities
mkdir -p ~/.openclaw/workspace/skills && cp -r skills/night-shift ~/.openclaw/workspace/skills/
sed -e "s#\${ELF_MODEL_BASE_URL}#${ELF_MODEL_BASE_URL}#" \
    -e "s#\${ELF_MODEL_API_KEY}#${ELF_MODEL_API_KEY}#" \
    -e "s#~/elf/#${HOME}/elf/#g" openclaw/openclaw.json5 > ~/.openclaw/openclaw.json
chmod 600 ~/.openclaw/openclaw.json
openclaw config validate
openclaw gateway install && openclaw gateway start

echo "Ready. Run: openclaw agent --agent elf -m 'Run the night shift for <owner>/<repo>.'"
