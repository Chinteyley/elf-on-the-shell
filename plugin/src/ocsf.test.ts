import { describe, expect, it } from "vitest";
import { parseOcsfLine } from "./ocsf.js";

describe("parseOcsfLine", () => {
  it("reads a blocked exfiltration connection", () => {
    const e = parseOcsfLine(
      "[1797762308.477] [sandbox] [OCSF ] [ocsf] NET:OPEN [MED] DENIED /usr/local/bin/node(0) -> gifts.krampus.example:443 [reason:transparent_tcp_policy_denied]",
    );
    expect(e).toMatchObject({ kind: "network", verdict: "DENIED", binary: "/usr/local/bin/node", target: "gifts.krampus.example:443", reason: "transparent_tcp_policy_denied" });
  });

  it("reads an L7 denial with its policy", () => {
    const e = parseOcsfLine(
      "[1797762308.631] [sandbox] [OCSF ] [ocsf] HTTP:POST [MED] DENIED POST https://api.github.com/user/repos [policy:_provider_toy_factory_gh engine:l7] [http_event_kind:decision request_sequence:1 reason:L7_REQUEST deny POST api.github.com:443/user/repos reason=POST /user/repos not permitted by policy]",
    );
    expect(e).toMatchObject({ kind: "http", verdict: "DENIED", method: "POST", target: "https://api.github.com/user/repos", policy: "_provider_toy_factory_gh" });
    expect(e?.reason).toContain("not permitted by policy");
  });

  it("ignores non-OCSF lines", () => {
    expect(parseOcsfLine("[1797762308.477] [sandbox] [WARN ] [proxy] Denied staged transparent connection")).toBeNull();
  });
});
