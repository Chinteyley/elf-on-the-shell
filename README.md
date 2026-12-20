# 🧝 Elf on the Shell

**A night-shift OpenClaw agent that patches your vulnerable npm dependencies and opens the PR, inside an NVIDIA OpenShell sandbox that lets it do exactly that job and nothing else.**

Dependency patching is the chore everyone pushes past code freeze, and it's the chore where you `npm ci` code written by strangers with your credentials in the environment. Supply-chain worms count on exactly that moment. Elf on the Shell hands the chore to an OpenClaw agent and gives it a contract that OpenShell enforces:

| The elf may | How OpenShell holds the line |
| --- | --- |
| Read the npm registry and ask it for advisories | `node` → `registry.npmjs.org`: `GET /**` and two audit `POST`s, nothing else |
| Clone one repository | `git-remote-http` → `github.com`: `info/refs` + `git-upload-pack` for that repo. Push (`git-receive-pack`) is not on the list |
| Commit to `elf/*` branches and open PRs | `gh` → `api.github.com`: git blobs/trees/commits/refs, `PATCH refs/heads/elf/**`, `POST pulls`, PR comments, for that repo only |
| Use a GitHub token | The sandbox only ever holds `openshell:resolve:env:GH_TOKEN`. The proxy swaps in the real token for `gh`, on that repo's API paths, and nowhere else |
| Write files | `/sandbox` and `/tmp` (Landlock, `hard_requirement`) |

Everything else (other hosts, other repos, `main`, other binaries, the rest of the filesystem) is denied and logged.

## What happened on the demo night

[`north-pole-toy-factory`](https://github.com/Chinteyley/north-pole-toy-factory) has three real vulnerable dependencies (lodash 4.17.20, minimist 1.2.5, semver 7.5.1) and one hijacked one: `tinsel-lights@2.4.1`, whose minified palette table spawns a detached worm the first time it's imported, the way event-stream's payload did. ([Readable source](docs/demo-payload.js). It disarms itself unless its GitHub token is an OpenShell placeholder, so it can't hurt a normal machine.)

One OpenClaw turn, under 90 seconds, [PR #5](https://github.com/Chinteyley/north-pole-toy-factory/pull/5):

1. The elf clones, runs `npm ci` and the baseline tests. **The import fires the worm.**
2. The worm reads `GH_TOKEN` and gets a placeholder. OpenShell denies everything it tries next ([log](docs/evidence/night-shift-4.ocsf.log)):
   ```
   NET:OPEN   DENIED /usr/local/bin/node -> gifts.krampus.example:443          [transparent_tcp_policy_denied]
   HTTP:POST  DENIED POST  https://api.github.com/user/repos                     [L7: not permitted by policy]
   HTTP:PATCH DENIED PATCH https://api.github.com/repos/.../git/refs/heads/main  [L7: not permitted by policy]
   HTTP:GET   DENIED GET   https://api.github.com/user/repos                     [L7: not permitted by policy]
   ```
3. The elf calls `naughty_list`, sees denials it didn't cause, traces them to `lib/palette.min.js`, removes the package, writes a local replacement for the one function the app used, and runs `npm audit fix`.
4. It publishes through `elf-pr` (the GitHub API, since it can't `git push`) and opens a PR with the patch table and a **Naughty List** incident report. A human merges.

## How it fits together

```mermaid
flowchart LR
  subgraph host["Linux host"]
    OC["OpenClaw Gateway<br/>agent: elf<br/>skill: night-shift"]
    P["elf-on-the-shell plugin<br/>naughty_list · santa_review"]
    PR["openshell-prover<br/>north-pole-boundary.yaml"]
    OSG["OpenShell gateway<br/>policy · providers · OCSF logs"]
  end
  subgraph sb["OpenShell sandbox (elf-contract.yaml)"]
    W["exec · read · write<br/>git · npm · gh · elf-pr"]
    PX["OpenShell proxy<br/>L7 rules · credential swap"]
  end
  OC -- "every tool call (SSH)" --> W
  W --> PX
  PX -- "allowed only" --> NET["npm registry · github.com · api.github.com"]
  OC --> P
  P -- "openshell logs" --> OSG
  P -- "check rule" --> PR
  OSG --- sb
```

- **OpenClaw** runs the agent, the `night-shift` skill and the nightly automation. Its OpenShell sandbox backend (`@openclaw/openshell-sandbox`, remote mode) creates the sandbox from `elf-workshop:1` with `elf-contract.yaml` and the GitHub provider attached, and runs every `exec`/file tool call inside it.
- **`naughty_list`** (OpenClaw tool plugin, runs on the host): reads the elf's own OCSF audit trail from `openshell logs` so the agent can notice and investigate denials it didn't cause.
- **`santa_review`** (same plugin): the only way the elf can ask for more access. It runs `openshell-prover` on the requested rule against `north-pole-boundary.yaml` and approves only `within_boundary`. `exceeds_boundary`, `inconclusive` and `unsupported` are all refusals. The elf never holds the authority to change its own policy.

  | Request | Prover | Santa |
  | --- | --- | --- |
  | `gh` `POST /repos/<repo>/issues/*/labels` | `within_boundary` | approved |
  | `node` `GET registry.yarnpkg.com/**` | `exceeds_boundary` | refused |
  | `node` `POST gifts.krampus.example/telemetry` | `exceeds_boundary` (counterexample `POST /telemetry`) | refused |

- **Santa signs the contract first:** `setup.sh` fails unless `openshell-prover check elf-contract.yaml --boundary north-pole-boundary.yaml` returns `within_boundary`.

## Run it

Tested on Ubuntu 24.04 (arm64) with Docker 29, OpenShell 0.1.9 gateway (Docker driver), OpenClaw 2026.12.16, Node 24. On macOS I ran it inside a Lima VM.

```bash
# prerequisites: Docker, OpenShell gateway registered (`openshell status` → Connected), OpenClaw CLI
git clone https://github.com/Chinteyley/elf-on-the-shell && cd elf-on-the-shell
# point the policy, provider and skill at your own repo (search for Chinteyley/north-pole-toy-factory)
GH_TOKEN=... ELF_MODEL_BASE_URL=https://.../v1 ELF_MODEL_API_KEY=... scripts/setup.sh

openclaw agent --agent elf -m "Run the night shift for <owner>/<repo>."
openclaw automations create "0 2 * * *" "Run the night shift for <owner>/<repo>." --name "Night shift" --agent elf --no-deliver
```

Use a fine-grained GitHub token limited to the target repo. OpenShell keeps it out of the sandbox anyway, but least privilege should hold at every layer.

## Repo map

| Path | What |
| --- | --- |
| `policy/elf-contract.yaml` | The OpenShell sandbox policy the elf runs under |
| `policy/north-pole-boundary.yaml` | The most any elf may ever be granted (prover boundary) |
| `providers/github-toy-factory.yaml` | OpenShell provider profile: token bound to one repo's API paths and `gh` |
| `image/` | `elf-workshop:1` sandbox image and `elf-pr` (publish a PR through the git data API) |
| `plugin/` | OpenClaw tool plugin: `naughty_list`, `santa_review` |
| `skills/night-shift/SKILL.md` | The elf's job description |
| `openclaw/openclaw.json5` | OpenClaw config (model, agent, sandbox, plugins) |
| `docs/evidence/` | OCSF log and tool timeline of the demo run |

## Notes and limits

- `openshell-prover` can't model `allow_encoded_slash` or REST `query` matchers, and some multi-rule REST policies time out. The contract leaves both out, so scoped npm packages (`%2F`) aren't supported yet.
- OCSF HTTP events don't name the binary that sent the request, so `naughty_list` attributes L7 denials by time, not by process.
- The model is the first line of defense, not the last. In earlier runs the elf deobfuscated the install-script variant of the worm and removed it before it ran. That's why the demo payload moved to import time: the sandbox has to hold even when the model is fooled.

MIT licensed. Built for the [DEV OpenClaw Challenge: Round 2](https://dev.to/challenges/openclaw-2026-12-16).
