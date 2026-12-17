import { DurableObject } from "cloudflare:workers";

export interface Env {
  DEV_COMPUTER: DurableObjectNamespace<DevComputerDO>;
  MCP_AUTH_TOKEN: string;
  GH_TOKEN: string;
  CLOUDFLARE_API_TOKEN: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CI_ORIGIN_ROUTER_URL?: string;
  CI_ORIGIN_ROUTER_TOKEN?: string;
  GIT_AUTHOR_NAME?: string;
  GIT_AUTHOR_EMAIL?: string;
}

const IDLE_SNAPSHOT_MS = 15 * 60 * 1000;

export class DevComputerDO extends DurableObject<Env> {
  private queue: Promise<unknown> = Promise.resolve();

  private exclusive<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op);
    this.queue = next.catch(() => {});
    return next;
  }

  private async ensureRunning() {
    const container = this.ctx.container;
    if (!container) throw new Error("Container binding not configured");
    if (!container.running) {
      const snapshotId = await this.ctx.storage.get<string>("snapshotId");
      container.start({
        entrypoint: ["sleep", "infinity"],
        enableInternet: true,
        ...(snapshotId ? { containerSnapshot: { id: snapshotId } as never } : {}),
      });
    }
    await container.setInactivityTimeout(IDLE_SNAPSHOT_MS + 60_000);
    await this.ctx.storage.setAlarm(Date.now() + IDLE_SNAPSHOT_MS);
    return container;
  }

  private buildEnv(): Record<string, string> {
    return {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: "/root",
      GH_TOKEN: this.env.GH_TOKEN,
      GITHUB_TOKEN: this.env.GH_TOKEN,
      CLOUDFLARE_API_TOKEN: this.env.CLOUDFLARE_API_TOKEN,
      CLOUDFLARE_ACCOUNT_ID: this.env.CLOUDFLARE_ACCOUNT_ID,
      GIT_AUTHOR_NAME: this.env.GIT_AUTHOR_NAME || "isuyee88",
      GIT_AUTHOR_EMAIL: this.env.GIT_AUTHOR_EMAIL || "85203394+isuyee88@users.noreply.github.com",
      GIT_COMMITTER_NAME: this.env.GIT_AUTHOR_NAME || "isuyee88",
      GIT_COMMITTER_EMAIL: this.env.GIT_AUTHOR_EMAIL || "85203394+isuyee88@users.noreply.github.com",
    };
  }

  async execShell(command: string, cwd = "/workspace", timeoutSec = 180) {
    return this.exclusive(async () => {
      const container = await this.ensureRunning();
      const safeTimeout = Math.min(Math.max(Number(timeoutSec) || 180, 5), 600);
      const proc = await container.exec(["timeout", String(safeTimeout), "bash", "-lc", command], {
        cwd,
        env: this.buildEnv(),
      });
      const out = await proc.output();
      const dec = new TextDecoder();
      return {
        ok: out.exitCode === 0,
        exitCode: out.exitCode,
        stdout: dec.decode(out.stdout).slice(-24_000),
        stderr: dec.decode(out.stderr).slice(-8_000),
      };
    });
  }

  async gitCommitAndPush(params: {
    repoDir: string;
    branch: string;
    message: string;
    createPr?: boolean;
    prTitle?: string;
    prBody?: string;
    harness?: string;
    sessionId?: string;
  }) {
    const harness = params.harness || "gemini-web";
    const sessionId = params.sessionId || "";
    const script = [
      "set -euo pipefail",
      "cd " + JSON.stringify(params.repoDir),
      "git fetch origin main",
      "git checkout -B " + JSON.stringify(params.branch) + " origin/main",
      "git add -A",
      "if git diff --cached --quiet; then echo 'NO_CHANGES'; exit 0; fi",
      "cat <<'EOF_MSG' > /tmp/commit_msg.txt",
      params.message,
      "",
      "Agent-Origin: gemini",
      "Agent-Harness: " + harness,
      "Agent-Source: cf-dev-computer",
      ...(sessionId ? ["Agent-Session: " + sessionId] : []),
      "EOF_MSG",
      "git commit -F /tmp/commit_msg.txt",
      "rm -f /tmp/commit_msg.txt",
      "git push -u origin " + JSON.stringify(params.branch) + " --force-with-lease",
      "SHA=$(git rev-parse HEAD)",
      'echo "SHA=$SHA"',
      ...(params.createPr
        ? [
            "PR_URL=$(gh pr create --base main --head " +
              JSON.stringify(params.branch) +
              " --title " +
              JSON.stringify(params.prTitle || params.message) +
              " --body " +
              JSON.stringify(params.prBody || params.message) +
              ")",
            'echo "PR_URL=$PR_URL"',
          ]
        : []),
    ].join("\n");

    const res = await this.execShell(script, params.repoDir, 180);
    const shaMatch = /SHA=([0-9a-f]{40})/.exec(res.stdout);
    const prMatch = /PR_URL=(https:\/\/github\.com\/[^\s]+)/.exec(res.stdout);
    const prNum = prMatch ? Number(/\/pull\/(\d+)/.exec(prMatch[1])?.[1] || 0) || undefined : undefined;

    if (res.ok && shaMatch && this.env.CI_ORIGIN_ROUTER_URL && this.env.CI_ORIGIN_ROUTER_TOKEN) {
      await fetch(this.env.CI_ORIGIN_ROUTER_URL.replace(/\/$/, "") + "/routes/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + this.env.CI_ORIGIN_ROUTER_TOKEN,
        },
        body: JSON.stringify({
          repo: "isuyee88/keitaro-benchmark-cf",
          harness,
          source: "cf-dev-computer",
          session_id: sessionId,
          branch: params.branch,
          sha: shaMatch[1],
          ...(prNum ? { pr: prNum } : {}),
        }),
      }).catch(() => {});
    }

    return { ...res, sha: shaMatch?.[1], prUrl: prMatch?.[1], prNumber: prNum };
  }

  async wranglerAction(repoDir: string, mode: "dry-run" | "deploy", envName?: string) {
    const envFlag = envName ? " --env " + JSON.stringify(envName) : "";
    const cmd = mode === "dry-run" ? "npx wrangler deploy --dry-run" + envFlag : "npx wrangler deploy" + envFlag;
    return this.execShell(cmd, repoDir, 240);
  }

  async saveSnapshot(stopAfter = false) {
    return this.exclusive(async () => {
      const container = this.ctx.container;
      if (!container?.running) {
        return {
          ok: true,
          skipped: "not_running",
          snapshotId: (await this.ctx.storage.get<string>("snapshotId")) ?? null,
        };
      }
      const snap = await container.snapshotContainer({ name: "workspace" });
      await this.ctx.storage.put("snapshotId", snap.id);
      if (stopAfter) await container.destroy();
      return { ok: true, snapshotId: snap.id, size: snap.size, stopped: stopAfter };
    });
  }

  async status() {
    return {
      running: this.ctx.container?.running ?? false,
      snapshotId: (await this.ctx.storage.get<string>("snapshotId")) ?? null,
    };
  }

  async alarm() {
    await this.saveSnapshot(true);
  }
}
