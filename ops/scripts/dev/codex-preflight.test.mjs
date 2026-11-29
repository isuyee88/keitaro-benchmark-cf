import test from "node:test";
import assert from "node:assert/strict";
import { stringify } from "smol-toml";
import {
  EXPECTED_SERVERS,
  inspectRepository,
  inspectEffective,
  validateServers,
  exitCode,
  WORKFLOW_ROLES,
} from "./codex-preflight.mjs";

const clean = () =>
  Object.fromEntries(
    Object.entries(EXPECTED_SERVERS).map(([name, policy]) => [
      name,
      {
        enabled: true,
        url: policy.url,
        ...(policy.tools ? { enabled_tools: [...policy.tools] } : {}),
        ...(name === "github"
          ? { bearer_token_env_var: "GITHUB_TOKEN", http_headers: { "X-MCP-Readonly": "true" } }
          : {}),
      },
    ]),
  );
const codes = (result) => result.issues.map((issue) => issue.code);
const fixture = () => {
  const files = new Map([
    [".codex/config.toml", 'sandbox_mode = "workspace-write"\napproval_policy = "on-request"\n'],
    ["package.json", JSON.stringify({ scripts: { deploy: "node ops/run.mjs deploy" } })],
  ]);
  for (const skill of ["codex-lifecycle", "track-delivery", "d1-migrations", "track-quality"]) {
    const body = `---\nname: ${skill}\ndescription: Repository workflow\n---\n`;
    files.set(`.agents/skills/${skill}/SKILL.md`, body + `.codex/.agents/skills/${skill}/SKILL.md`);
    files.set(`.codex/.agents/skills/${skill}/SKILL.md`, body + "Canonical workflow");
  }
  for (const role of ["cloudflare-reviewer", "release-gate-auditor"]) {
    files.set(`.codex/agents/${role}.toml`, `name = "${role}"\nsandbox_mode = "read-only"\n`);
  }
  for (const [name, policy] of Object.entries(WORKFLOW_ROLES)) {
    files.set(
      `.codex/agents/${name}.toml`,
      stringify({
        name,
        description: "Module role",
        sandbox_mode: policy.sandbox,
        developer_instructions: "Follow contract.",
        required_skills: [...policy.skills],
        required_mcp: [...policy.mcp],
      }),
    );
  }
  const reader = (path) => {
    const relative = path.replaceAll("\\", "/").split("/fixture/").at(-1);
    if (!files.has(relative)) throw new Error("Private path and secret must not appear in output");
    return files.get(relative);
  };
  return { files, reader };
};

// Write these cases before the implementation: they cover bypass and broken-config behavior.
test("quality skill must have its discoverable entrypoint and canonical contract", () => {
  for (const [file, code] of [
    [".agents/skills/track-quality/SKILL.md", "track-quality.entrypoint"],
    [".codex/.agents/skills/track-quality/SKILL.md", "track-quality.body"],
  ]) {
    const f = fixture();
    f.files.delete(file);
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(code));
  }
});

test("bounded project MCP entries pass without claiming an online call", () => {
  const result = validateServers(clean());
  assert.equal(result.status, "pass");
  assert.equal(result.evidenceLevel, "configuration-only");
});
test("missing, disabled and redirected endpoints fail", () => {
  for (const mutate of [
    (s) => {
      delete s.github;
    },
    (s) => {
      s.github.enabled = false;
    },
    (s) => {
      s.github.url = "https://unexpected.invalid/mcp";
    },
  ]) {
    const servers = clean();
    mutate(servers);
    assert.equal(validateServers(servers).status, "fail");
  }
});
test("absent allowlist or added write tool is rejected", () => {
  for (const name of ["github", "cloudflare_docs", "context7", "cloudflare_api"]) {
    const servers = clean();
    delete servers[name].enabled_tools;
    assert.ok(codes(validateServers(servers)).includes(`${name}.tools`));
  }
  const servers = clean();
  servers.github.enabled_tools.push("issue_write");
  assert.ok(codes(validateServers(servers)).includes("github.tools"));
});
test("literal credentials are rejected without reflecting their values", () => {
  const servers = clean();
  servers.github.http_headers = { Authorization: "Bearer private-test-token" };
  servers.context7.env = { API_KEY: "private-test-key" };
  const result = validateServers(servers);
  assert.ok(codes(result).includes("github.credentials"));
  assert.ok(codes(result).includes("context7.credentials"));
  assert.doesNotMatch(JSON.stringify(result), /private-test-token|private-test-key/);
});
test("repository rejects extra MCP servers while effective user config tolerates them", () => {
  const servers = {
    ...clean(),
    optional: { command: "private-command", env: { KEY: "never-output" } },
    toString: { command: "inherited-name" },
  };
  const repository = validateServers(servers, "repository");
  assert.equal(repository.status, "fail");
  assert.ok(codes(repository).includes("servers.extra"));
  assert.deepEqual(repository.extraServers, ["optional", "toString"]);
  assert.doesNotMatch(JSON.stringify(repository), /private-command|inherited-name|never-output/);

  const effective = validateServers(servers, "effective");
  assert.equal(effective.status, "pass");
  assert.deepEqual(effective.extraServers, ["optional", "toString"]);
  assert.doesNotMatch(JSON.stringify(effective), /private-command|inherited-name|never-output/);
});
test("invalid TOML is a policy failure with redacted diagnostics", () => {
  const f = fixture();
  f.files.set(".codex/config.toml", 'oops = "private-invalid');
  const result = inspectRepository("/fixture", { read: f.reader });
  assert.ok(codes(result).includes("project.parse"));
  assert.equal(exitCode(result), 1);
  assert.doesNotMatch(JSON.stringify(result), /private-invalid/);
});
test("missing entrypoint and malformed canonical skill are reported", () => {
  const f = fixture();
  f.files.delete(".agents/skills/track-delivery/SKILL.md");
  f.files.set(".codex/.agents/skills/codex-lifecycle/SKILL.md", "# no frontmatter");
  const result = inspectRepository("/fixture", { read: f.reader });
  assert.ok(codes(result).includes("track-delivery.entrypoint"));
  assert.ok(codes(result).includes("codex-lifecycle.body"));
  assert.doesNotMatch(JSON.stringify(result), /Private path and secret/);
});
test("review role must retain read-only sandbox", () => {
  const f = fixture();
  f.files.set(".codex/agents/cloudflare-reviewer.toml", 'sandbox_mode = "workspace-write"');
  assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes("cloudflare-reviewer.sandbox"));
});
test("three-role workflow requires bounded, model-inheriting roles", () => {
  const f = fixture();
  f.files.set(
    ".codex/config.toml",
    stringify({ sandbox_mode: "workspace-write", approval_policy: "on-request", mcp_servers: clean() }),
  );
  const roles = Object.fromEntries(Object.entries(WORKFLOW_ROLES).map(([name, policy]) => [name, policy.sandbox]));
  for (const [name, sandbox] of Object.entries(roles)) {
    const policy = WORKFLOW_ROLES[name];
    f.files.set(
      `.codex/agents/${name}.toml`,
      stringify({
        name,
        description: "Module role",
        sandbox_mode: sandbox,
        developer_instructions: "Follow the module contract.",
        required_skills: [...policy.skills],
        required_mcp: [...policy.mcp],
      }),
    );
  }
  assert.equal(inspectRepository("/fixture", { read: f.reader }).status, "pass");
  for (const [name, sandbox] of Object.entries(roles)) {
    const policy = WORKFLOW_ROLES[name];
    const path = `.codex/agents/${name}.toml`;
    const previous = f.files.get(path);
    f.files.delete(path);
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.parse`));
    f.files.set(
      path,
      stringify({
        name,
        description: "Module role",
        sandbox_mode: sandbox === "read-only" ? "workspace-write" : "danger-full-access",
        developer_instructions: "Follow contract.",
        required_skills: [...policy.skills],
        required_mcp: [...policy.mcp],
      }),
    );
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.sandbox`));
    f.files.set(path, previous + '\nmodel = "unrequested-model"\n');
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.model`));
    for (const field of ["name", "description", "developer_instructions"]) {
      const invalid = {
        name,
        description: "Module role",
        sandbox_mode: sandbox,
        developer_instructions: "Follow contract.",
        required_skills: [...policy.skills],
        required_mcp: [...policy.mcp],
        [field]: 42,
      };
      f.files.set(path, stringify(invalid));
      assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.identity`));
    }
    f.files.set(path, previous);
  }
});
test("three-role workflow rejects missing, unknown and duplicate capabilities", () => {
  for (const [name, policy] of Object.entries(WORKFLOW_ROLES)) {
    const f = fixture();
    const path = `.codex/agents/${name}.toml`;
    const base = {
      name,
      description: "Module role",
      sandbox_mode: policy.sandbox,
      developer_instructions: "Follow contract.",
      required_skills: [...policy.skills],
      required_mcp: [...policy.mcp],
    };
    f.files.set(path, stringify({ ...base, required_skills: base.required_skills.slice(1) }));
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.required_skills.scope`));
    f.files.set(path, stringify({ ...base, required_mcp: base.required_mcp.slice(1) }));
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.required_mcp.scope`));
    f.files.set(path, stringify({ ...base, required_skills: ["unknown-skill"] }));
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.required_skills`));
    f.files.set(path, stringify({ ...base, required_mcp: [base.required_mcp[0], base.required_mcp[0]] }));
    assert.ok(codes(inspectRepository("/fixture", { read: f.reader })).includes(`${name}.required_mcp`));
  }
});
test("bare deploy script and permissive project sandbox are rejected", () => {
  const f = fixture();
  f.files.set("package.json", JSON.stringify({ scripts: { deploy: "wrangler deploy" } }));
  f.files.set(".codex/config.toml", 'sandbox_mode = "danger-full-access"\napproval_policy = "never"');
  const result = inspectRepository("/fixture", { read: f.reader });
  assert.ok(codes(result).includes("deploy.route"));
  assert.ok(codes(result).includes("project.sandbox"));
  assert.ok(codes(result).includes("project.approval"));
});
test("effective CLI absence or invalid JSON is unavailable, not a policy pass", () => {
  for (const execute of [
    () => ({ error: { code: "ENOENT" } }),
    () => ({ status: 0, stdout: "not json with secret" }),
  ]) {
    const result = inspectEffective("/fixture", { execute });
    assert.equal(result.status, "unavailable");
    assert.equal(exitCode(result), 2);
    assert.doesNotMatch(JSON.stringify(result), /not json with secret/);
  }
});
test("effective config validates merged tool overrides and preserves auth labels", () => {
  const servers = clean();
  const calls = [];
  const execute = (_command, args, options) => {
    calls.push({ args, shell: options.shell });
    return {
      status: 0,
      stdout: JSON.stringify(
        args[1] === "list"
          ? [
              ...Object.keys(servers).map((name) => ({ name, auth_status: "unsupported" })),
              { name: "global", auth_status: "unknown" },
            ]
          : {
              name: args[2],
              enabled: servers[args[2]].enabled,
              enabled_tools: servers[args[2]].enabled_tools,
              transport: {
                url: servers[args[2]].url,
                bearer_token_env_var: servers[args[2]].bearer_token_env_var,
                http_headers: servers[args[2]].http_headers,
              },
            },
      ),
    };
  };
  const result = inspectEffective("/fixture", { execute });
  assert.equal(result.status, "pass");
  assert.equal(result.servers.find((s) => s.name === "github").authStatus, "unsupported");
  assert.deepEqual(result.extraServers, ["global"]);
  assert.ok(calls.every((call) => call.shell === false));
  servers.github.enabled_tools.push("create_pull_request");
  assert.equal(inspectEffective("/fixture", { execute }).status, "fail");
});
test("complete repository configuration parses with a BOM and passes all local gates", () => {
  const f = fixture();
  f.files.set(
    ".codex/config.toml",
    "\uFEFF" +
      stringify({
        sandbox_mode: "workspace-write",
        approval_policy: "on-request",
        mcp_servers: clean(),
      }),
  );
  const result = inspectRepository("/fixture", { read: f.reader });
  assert.equal(result.status, "pass");
  assert.equal(exitCode(result), 0);
  assert.equal(result.servers.length, 5);
});

test("GitHub requires a server read-only header and rejects unknown static or env headers", () => {
  for (const http_headers of [
    undefined,
    {},
    { "X-MCP-Readonly": "false" },
    { "X-MCP-Readonly": "true", "X-Unknown": "private-header" },
  ]) {
    const servers = clean();
    servers.github.http_headers = http_headers;
    const result = validateServers(servers);
    assert.ok(codes(result).includes("github.headers"));
    assert.doesNotMatch(JSON.stringify(result), /private-header/);
  }
  const servers = clean();
  servers.context7.http_headers = { "X-Unknown": "private-header" };
  servers.github.env_http_headers = { "X-Unknown": "PRIVATE_ENV" };
  const result = validateServers(servers);
  assert.ok(codes(result).includes("context7.headers"));
  assert.ok(codes(result).includes("github.headers"));
  assert.doesNotMatch(JSON.stringify(result), /private-header|PRIVATE_ENV/);
});
