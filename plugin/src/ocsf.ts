// Parses OpenShell's shorthand OCSF log lines, e.g.
//   [1797762308.477] [sandbox] [OCSF ] [ocsf] NET:OPEN [MED] DENIED /usr/local/bin/node(0) -> gifts.krampus.example:443 [reason:transparent_tcp_policy_denied]
//   [1797762308.631] [sandbox] [OCSF ] [ocsf] HTTP:POST [MED] DENIED POST https://api.github.com/user/repos [policy:x engine:l7] [... reason:L7_REQUEST deny ...]
export type OcsfEvent = {
  at: string;
  kind: "network" | "http";
  verdict: "ALLOWED" | "DENIED";
  severity: string;
  binary: string | null;
  method: string | null;
  target: string;
  policy: string | null;
  reason: string | null;
};

const LINE = /^\[(\d+(?:\.\d+)?)\] \[sandbox\] \[OCSF\s*\] \[ocsf\] (NET|HTTP):(\w+) \[(\w+)\] (ALLOWED|DENIED) (.*)$/;

export function parseOcsfLine(line: string): OcsfEvent | null {
  const m = LINE.exec(line.trim());
  if (!m) return null;
  const [, ts, family, action, severity, verdict, rest] = m;
  const tags = [...rest.matchAll(/\[([^\]]*)\]/g)].map((t) => t[1]);
  const tag = (key: string) => {
    for (const t of tags) {
      const hit = new RegExp(`(?:^|\\s)${key}:(.*?)(?=\\s\\w+:|$)`).exec(t);
      if (hit) return hit[1].trim();
    }
    return null;
  };
  const head = rest.replace(/\s*\[.*$/, "").trim();
  const at = new Date(Number(ts) * 1000).toISOString();
  const reason = tag("reason");

  if (family === "HTTP") {
    const [method, url] = head.split(/\s+/, 2);
    return { at, kind: "http", verdict: verdict as OcsfEvent["verdict"], severity, binary: null, method: method ?? action, target: url ?? head, policy: tag("policy"), reason };
  }
  // NET events: "/path/bin(pid) -> host:port", or a bare host for DNS refusals.
  const arrow = /^(\S+?)\(\d+\) -> (\S+)$/.exec(head);
  if (action === "LISTEN" || (!arrow && !head)) return null;
  return {
    at,
    kind: "network",
    verdict: verdict as OcsfEvent["verdict"],
    severity,
    binary: arrow ? arrow[1] : null,
    method: null,
    target: arrow ? arrow[2] : head,
    policy: tag("policy"),
    reason,
  };
}
