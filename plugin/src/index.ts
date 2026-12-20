import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { Type } from "typebox";
import { defineToolPlugin } from "openclaw/plugin-sdk/tool-plugin";
import { parseOcsfLine, type OcsfEvent } from "./ocsf.js";

const run = promisify(execFile);

// Host-side tools for a sandboxed elf. They run on the OpenClaw Gateway host, outside the
// OpenShell sandbox, so the elf can read its own audit trail and ask for new access without
// ever holding the authority to grant it.
type Config = {
  openshellCommand?: string;
  proverCommand?: string;
  contractPath?: string;
  boundaryPath?: string;
  sandboxPrefix?: string;
};

const HOST = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
const BINARY = /^\/[A-Za-z0-9._/-]+$/;
const HTTP_PATH = /^\/[A-Za-z0-9._~*/-]*$/;
const RULE_NAME = /^[a-z][a-z0-9_]{0,40}$/;
const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;

async function elfSandbox(openshell: string, prefix: string): Promise<string> {
  const { stdout } = await run(openshell, ["sandbox", "list", "-o", "json"], { timeout: 30_000 });
  const listed = JSON.parse(stdout) as { sandboxes?: Array<{ name?: string; metadata?: { name?: string; created_at?: string } }> };
  const names = (listed.sandboxes ?? [])
    .map((s) => ({ name: s.name ?? s.metadata?.name ?? "", created: s.metadata?.created_at ?? "" }))
    .filter((s) => s.name.startsWith(prefix))
    .sort((a, b) => b.created.localeCompare(a.created));
  if (!names[0]) throw new Error(`no OpenShell sandbox named ${prefix}* is running`);
  return names[0].name;
}

export default defineToolPlugin({
  id: "elf-on-the-shell",
  name: "Elf on the Shell",
  description: "Naughty List (OpenShell audit trail) and Santa's Review (prover-gated access requests) for sandboxed elves.",
  configSchema: Type.Object({
    openshellCommand: Type.Optional(Type.String({ description: "OpenShell CLI path." })),
    proverCommand: Type.Optional(Type.String({ description: "openshell-prover path." })),
    contractPath: Type.Optional(Type.String({ description: "The elf's current sandbox policy (candidate base)." })),
    boundaryPath: Type.Optional(Type.String({ description: "Santa's boundary policy: the most any elf may be granted." })),
    sandboxPrefix: Type.Optional(Type.String({ description: "Name prefix of OpenClaw-managed sandboxes." })),
  }),
  tools: (tool) => [
    tool({
      name: "naughty_list",
      label: "Naughty List",
      description:
        "Read what NVIDIA OpenShell blocked (and allowed) in your own sandbox recently: every denied connection and HTTP request, with the binary that tried it and the policy reason. Use it after installing dependencies or running untrusted code.",
      parameters: Type.Object({
        sinceMinutes: Type.Integer({ minimum: 1, maximum: 1440, description: "How far back to look." }),
      }),
      workspaceAccess: false,
      async execute({ sinceMinutes }, config: Config, context) {
        const openshell = config.openshellCommand ?? "openshell";
        const sandbox = await elfSandbox(openshell, config.sandboxPrefix ?? "oc-");
        const { stdout } = await run(
          openshell,
          ["logs", sandbox, "--since", `${sinceMinutes}m`, "--source", "sandbox", "-n", "5000"],
          { timeout: 60_000, maxBuffer: 32 * 1024 * 1024 },
        );
        context.signal?.throwIfAborted();
        const events = stdout.split("\n").map(parseOcsfLine).filter((e): e is OcsfEvent => e !== null);
        const naughty = events.filter((e) => e.verdict === "DENIED");
        const nice = events.filter((e) => e.verdict === "ALLOWED");
        return {
          sandbox,
          naughty,
          niceCount: nice.length,
          niceTargets: [...new Set(nice.map((e) => e.target))].slice(0, 40),
        };
      },
    }),
    tool({
      name: "santa_review",
      label: "Santa's Review",
      description:
        "Ask for network access your OpenShell contract does not grant. Santa adds the rule to your current contract and runs the OpenShell policy prover against the North Pole boundary. Only `within_boundary` is approved; anything else (exceeds_boundary, inconclusive, unsupported) is refused with the prover's counterexample. You cannot grant yourself access any other way.",
      parameters: Type.Object({
        ruleName: Type.String({ description: "snake_case name for the rule, e.g. pypi_read." }),
        binary: Type.String({ description: "Absolute path of the executable that needs access, e.g. /usr/local/bin/node." }),
        host: Type.String({ description: "Destination host, e.g. registry.npmjs.org." }),
        port: Type.Integer({ minimum: 1, maximum: 65535 }),
        method: Type.Optional(Type.Union(METHODS.map((m) => Type.Literal(m)))),
        path: Type.Optional(Type.String({ description: "HTTP path glob, e.g. /repos/owner/repo/**. Requires method." })),
        justification: Type.String({ description: "Why the night shift needs this." }),
      }),
      workspaceAccess: false,
      async execute({ ruleName, binary, host, port, method, path, justification }, config: Config) {
        // Every field lands in a YAML policy, so validate at this boundary instead of escaping.
        if (!RULE_NAME.test(ruleName)) return { verdict: "refused", reason: "ruleName must be snake_case" };
        if (!BINARY.test(binary)) return { verdict: "refused", reason: "binary must be an absolute path" };
        if (!HOST.test(host)) return { verdict: "refused", reason: "host must be a plain DNS name" };
        if (path !== undefined && (!method || !HTTP_PATH.test(path))) {
          return { verdict: "refused", reason: "path needs a method and must be a plain absolute glob" };
        }

        // The contract was proven within the boundary at setup, and network rules only add
        // access, so contract + rule stays inside iff the rule does. Proving the rule alone
        // (with the contract's filesystem/process header) keeps the solver fast.
        const contract = await readFile(config.contractPath ?? "elf-contract.yaml", "utf8");
        const header = contract.split(/^network_policies:/m)[0].trimEnd();
        const endpoint = method
          ? `      - host: ${host}\n        port: ${port}\n        protocol: rest\n        enforcement: enforce\n        rules:\n          - allow: { method: ${method}, path: "${path ?? "/**"}" }\n`
          : `      - host: ${host}\n        port: ${port}\n`;
        const candidate = `${header}\n\nnetwork_policies:\n  ${ruleName}:\n    endpoints:\n${endpoint}    binaries:\n      - path: ${binary}\n`;

        const dir = await mkdtemp(join(tmpdir(), "santa-"));
        try {
          const file = join(dir, "candidate.yaml");
          await writeFile(file, candidate, { mode: 0o600 });
          const prover = config.proverCommand ?? "openshell-prover";
          const out = await run(
            prover,
            ["check", file, "--boundary", config.boundaryPath ?? "north-pole-boundary.yaml", "--output", "json", "--timeout", "20s"],
            { timeout: 60_000 },
          ).catch((err: { stdout?: string; message: string }) => ({ stdout: err.stdout ?? "", stderr: err.message }));
          const proof = JSON.parse(out.stdout || "{}") as { result?: string; counterexample?: unknown; reason?: string; reason_code?: string };
          const approved = proof.result === "within_boundary";
          return {
            verdict: approved ? "approved" : "refused",
            prover: proof.result ?? "error",
            counterexample: proof.counterexample ?? null,
            reason: proof.reason ?? proof.reason_code ?? null,
            request: { ruleName, binary, host, port, method: method ?? null, path: path ?? null, justification },
            next: approved
              ? "Santa signed it. The operator applies signed rules with `openshell policy update`; retry after it lands."
              : "Do not retry or look for another route. Report this refusal in your summary.",
          };
        } finally {
          await rm(dir, { recursive: true, force: true });
        }
      },
    }),
  ],
});
