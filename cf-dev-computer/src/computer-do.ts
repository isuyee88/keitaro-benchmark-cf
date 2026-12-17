import { DurableObject } from "cloudflare:workers";
import {
  getStoredConfig,
  putStoredConfig,
  type ConfigEnv,
  type HarnessKind,
  type ProfileConfig,
} from "./config-store";

export interface SecretsStoreBinding {
  get(): Promise<string>;
}

export interface Env extends ConfigEnv {
  DEV_COMPUTER: DurableObjectNamespace<DevComputerDO>;
  MCP_AUTH_TOKEN: string;
  GITHUB_PAT_SECRET?: SecretsStoreBinding;
  GH_TOKEN?: string;
  CLOUDFLARE_API_TOKEN?: string;
  CLOUDFLARE_ACCOUNT_ID: string;
  CI_ORIGIN_ROUTER_URL?: string;
  CI_ORIGIN_ROUTER_TOKEN?: string;
  GIT_AUTHOR_NAME?: string;
  GIT_AUTHOR_EMAIL?: string;
}

export class DevComputerDO extends DurableObject<Env> {
  private queue: Promise<unknown> = Promise.resolve();
  private cachedConfig: ProfileConfig | null = null;
  private cachedGhToken: string | null = null;

  private exclusive<T>(op: () => Promise<T>): Promise<T> {
    const next = this.queue.then(op);
    this.queue = next.catch(() => {});
    return next;
  }

  private async loadConfig(): Promise<ProfileConfig> {
    if (this.cachedConfig) return this.cachedConfig;
    const { config } = await getStoredConfig(this.env);
    this.cachedConfig = config;
    return config;
  }

  private async resolveGitHubToken(): Promise<string> {
    if (this.cachedGhToken) return this.cachedGhToken;
    if (this.env.GITHUB_PAT_SECRET) {
      try {
        const fromStore = (await this.env.GITHUB_PAT_SECRET.get())?.trim();
        if (fromStore) {
          this.cachedGhToken = fromStore;
          return fromStore;
        }
      } catch {
        // Fall back to Worker secret GH_TOKEN if Secrets Store is unavailable locally
      }
    }
    const fallback = (this.env.GH_TOKEN || "").trim();
    if (fallback) this.cachedGhToken = fallback;
    return fallback;
  }

  async getConfig() {
    const res = await getStoredConfig(this.env);
    this.cachedConfig = res.config;
    return res;
  }

  async setConfig(patch: Partial<Omit<ProfileConfig, "updatedAt">>) {
    const res = await putStoredConfig(this.env, patch);
    if (res.ok && res.config) this.cachedConfig = res.config;
    return res;
  }

  private async ensureRunning() {
    const container = this.ctx.container;
    if (!container) throw new Error("Container binding not configured");
    const cfg = await this.loadConfig();
    const idleMs =
      Math.min(Math.max(cfg.idleSnapshotMinutes || 10, 3), 120) * 60 * 1000;
    if (!container.running) {
      const snapshotId = await this.ctx.storage.get<string>("snapshotId");
      if (snapshotId) {
        container.start({
          entrypoint: ["sleep", "infinity"],
          enableInternet: true,
          instance: "standard-2",
          containerSnapshot: { id: snapshotId },
        });
      } else {
        const baseImage = container.images?.base;
        if (!baseImage) {
          throw new Error(
            "Container base image not configured in ctx.container.images.base",
          );
        }
        container.start({
          entrypoint: ["sleep", "infinity"],
          enableInternet: true,
          instance: "standard-2",
          image: baseImage,
        });
      }
    }
    await container.setInactivityTimeout(idleMs + 60_000);
    await this.ctx.storage.setAlarm(Date.now() + idleMs);
    return container;
  }

  private async buildEnv(): Promise<Record<string, string>> {
    const ghToken = await this.resolveGitHubToken();
    const envMap: Record<string, string> = {
      PATH: "/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin",
      HOME: "/root",
      CLOUDFLARE_ACCOUNT_ID: this.env.CLOUDFLARE_ACCOUNT_ID || "",
      GIT_AUTHOR_NAME: this.env.GIT_AUTHOR_NAME || "isuyee88",
      GIT_AUTHOR_EMAIL:
        this.env.GIT_AUTHOR_EMAIL ||
        "85203394+isuyee88@users.noreply.github.com",
      GIT_COMMITTER_NAME: this.env.GIT_AUTHOR_NAME || "isuyee88",
      GIT_COMMITTER_EMAIL:
        this.env.GIT_AUTHOR_EMAIL ||
        "85203394+isuyee88@users.noreply.github.com",
    };
    if (ghToken) {
      envMap.GH_TOKEN = ghToken;
      envMap.GITHUB_TOKEN = ghToken;
    }
    if (this.env.CLOUDFLARE_API_TOKEN) {
      envMap.CLOUDFLARE_API_TOKEN = this.env.CLOUDFLARE_API_TOKEN;
    }
    return envMap;
  }

  async execShell(command: string, cwd = "/workspace", timeoutSec = 180) {
    return this.exclusive(async () => {
      const container = await this.ensureRunning();
      const safeTimeout = Math.min(Math.max(Number(timeoutSec) || 180, 5), 600);
      const proc = await container.exec(
        ["timeout", String(safeTimeout), "bash", "-lc", command],
        {
          cwd,
          env: await this.buildEnv(),
        },
      );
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

  async readFile(filePath: string, startLine = 1, maxLines = 200) {
    const safeStart = Math.max(1, Math.floor(startLine));
    const safeEnd =
      safeStart + Math.min(Math.max(1, Math.floor(maxLines)), 1000) - 1;
    const cmd =
      "nl -ba " +
      JSON.stringify(filePath) +
      " | sed -n '" +
      safeStart +
      "," +
      safeEnd +
      "p'";
    return this.execShell(cmd, "/workspace", 30);
  }

  async writeFile(filePath: string, content: string) {
    const bytes = new TextEncoder().encode(content);
    let bin = "";
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    const b64Str = btoa(bin);
    const script = [
      "set -euo pipefail",
      'mkdir -p "$(dirname ' + JSON.stringify(filePath) + ')"',
      "printf '%s' " +
        JSON.stringify(b64Str) +
        " | base64 -d > " +
        JSON.stringify(filePath),
      "wc -c " + JSON.stringify(filePath),
    ].join("\n");
    return this.execShell(script, "/workspace", 30);
  }

  async bootstrapWorkspace(params: {
    repo?: string;
    repoDir?: string;
    installDeps?: boolean;
    saveSnapshot?: boolean;
  }) {
    const cfg = await this.loadConfig();
    const targetRepo = params.repo || cfg.defaultRepo;
    const targetDir = params.repoDir || cfg.defaultRepoDir;
    const script = [
      "set -euo pipefail",
      "gh auth setup-git",
      "if [ -d " + JSON.stringify(targetDir + "/.git") + " ]; then",
      "  cd " + JSON.stringify(targetDir) + " && git fetch origin main --quiet",
      "  if git diff --quiet && git diff --cached --quiet; then git checkout main --quiet && git pull --ff-only origin main --quiet || true; fi",
      "else",
      "  mkdir -p /workspace && gh repo clone " +
        JSON.stringify(targetRepo) +
        " " +
        JSON.stringify(targetDir) +
        " -- --depth=50",
      "fi",
      ...(params.installDeps
        ? [
            "cd " +
              JSON.stringify(targetDir) +
              " && npm ci --no-audit --no-fund",
          ]
        : []),
      "cd " + JSON.stringify(targetDir) + " && git rev-parse --short HEAD",
    ].join("\n");
    const res = await this.execShell(script, "/workspace", 300);
    let snapshot = null;
    if (res.ok && params.saveSnapshot !== false) {
      snapshot = await this.saveSnapshot(false);
    }
    return { ...res, repo: targetRepo, repoDir: targetDir, snapshot };
  }

  async execBackground(command: string, cwd = "/workspace") {
    const jobId =
      "job-" +
      Date.now().toString(36) +
      "-" +
      Math.random().toString(36).slice(2, 6);
    const jobDir = "/tmp/cf-jobs/" + jobId;
    const script = [
      "set -euo pipefail",
      "mkdir -p " + JSON.stringify(jobDir),
      "cat <<'EOF_CMD' > " + JSON.stringify(jobDir + "/run.sh"),
      "set -o pipefail",
      command,
      "EOF_CMD",
      "chmod +x " + JSON.stringify(jobDir + "/run.sh"),
      "nohup bash -lc " +
        JSON.stringify(
          "cd " +
            JSON.stringify(cwd) +
            " && bash " +
            JSON.stringify(jobDir + "/run.sh") +
            "; rc=$?; echo $rc > " +
            JSON.stringify(jobDir + "/rc"),
        ) +
        " > " +
        JSON.stringify(jobDir + "/stdout.log") +
        " 2>&1 < /dev/null &",
      "PID=$!",
      "echo $PID > " + JSON.stringify(jobDir + "/pid"),
      'echo "JOB_ID=' + jobId + ' PID=$PID"',
    ].join("\n");
    const res = await this.execShell(script, "/workspace", 30);
    const pidMatch = /PID=(\d+)/.exec(res.stdout);
    return {
      ok: res.ok,
      jobId,
      pid: pidMatch ? Number(pidMatch[1]) : null,
      logPath: jobDir + "/stdout.log",
      stderr: res.stderr,
    };
  }

  async jobStatus(jobId: string, tailLines = 80) {
    const safeId = jobId.replace(/[^a-zA-Z0-9_-]/g, "");
    const safeTail = Math.min(Math.max(Number(tailLines) || 80, 10), 400);
    const jobDir = "/tmp/cf-jobs/" + safeId;
    const script = [
      "set -euo pipefail",
      "if [ ! -d " +
        JSON.stringify(jobDir) +
        " ]; then echo 'NOT_FOUND=true'; exit 0; fi",
      "PID=$(cat " + JSON.stringify(jobDir + "/pid") + " 2>/dev/null || true)",
      "RC=$(cat " + JSON.stringify(jobDir + "/rc") + " 2>/dev/null || true)",
      'RUNNING="false"',
      'if [ -n "$PID" ] && kill -0 "$PID" 2>/dev/null; then RUNNING="true"; fi',
      'echo "RUNNING=$RUNNING"',
      'echo "RC=$RC"',
      'echo "---LOG_START---"',
      "tail -n " +
        String(safeTail) +
        " " +
        JSON.stringify(jobDir + "/stdout.log") +
        " 2>/dev/null || true",
    ].join("\n");
    const res = await this.execShell(script, "/workspace", 30);
    if (res.stdout.includes("NOT_FOUND=true")) {
      return { ok: false, jobId: safeId, error: "Job not found" };
    }
    const running = /RUNNING=true/.test(res.stdout);
    const rcMatch = /RC=(\d+)/.exec(res.stdout);
    const logIdx = res.stdout.indexOf("---LOG_START---\n");
    const logTail =
      logIdx >= 0 ? res.stdout.slice(logIdx + "---LOG_START---\n".length) : "";
    return {
      ok: true,
      jobId: safeId,
      running,
      exitCode: rcMatch ? Number(rcMatch[1]) : null,
      logTail,
    };
  }

  async gitCommitAndPush(params: {
    repo?: string;
    repoDir?: string;
    branch: string;
    message: string;
    createPr?: boolean;
    prTitle?: string;
    prBody?: string;
    harness?: HarnessKind;
    sessionId?: string;
    skipHooks?: boolean;
  }) {
    const cfg = await this.loadConfig();
    const targetRepo = params.repo || cfg.defaultRepo;
    const targetDir = params.repoDir || cfg.defaultRepoDir;
    const harness = params.harness || cfg.defaultHarness || "gemini-web";
    const sessionId = params.sessionId || cfg.defaultSessionId || "";
    const skipHooks = params.skipHooks !== false;
    const noVerifyFlag = skipHooks ? " --no-verify" : "";
    const script = [
      "set -euo pipefail",
      "gh auth setup-git",
      "cd " + JSON.stringify(targetDir),
      "git fetch origin main --quiet",
      'if git diff --quiet && git diff --cached --quiet && [ -z "$(git status --porcelain)" ]; then',
      "  git checkout -B " +
        JSON.stringify(params.branch) +
        " origin/main --quiet",
      "else",
      "  git checkout -B " + JSON.stringify(params.branch) + " --quiet",
      "fi",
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
      "git commit" + noVerifyFlag + " -F /tmp/commit_msg.txt",
      "rm -f /tmp/commit_msg.txt",
      "git push" +
        noVerifyFlag +
        " -u origin " +
        JSON.stringify(params.branch) +
        " --force-with-lease",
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

    const res = await this.execShell(script, targetDir, 180);
    const shaMatch = /SHA=([0-9a-f]{40})/.exec(res.stdout);
    const prMatch = /PR_URL=(https:\/\/github\.com\/[^\s]+)/.exec(res.stdout);
    const prNum = prMatch
      ? Number(/\/pull\/(\d+)/.exec(prMatch[1])?.[1] || 0) || undefined
      : undefined;
    const routerUrl = (
      this.env.CI_ORIGIN_ROUTER_URL ||
      cfg.ciOriginRouterUrl ||
      ""
    ).replace(/\/$/, "");

    if (res.ok && shaMatch && routerUrl && this.env.CI_ORIGIN_ROUTER_TOKEN) {
      await fetch(routerUrl + "/routes/register", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: "Bearer " + this.env.CI_ORIGIN_ROUTER_TOKEN,
        },
        body: JSON.stringify({
          repo: targetRepo,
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

  async wranglerAction(
    repoDir: string | undefined,
    mode: "dry-run" | "deploy",
    envName?: string,
  ) {
    const cfg = await this.loadConfig();
    const targetDir = repoDir || cfg.defaultRepoDir;
    const envFlag = envName ? " --env " + JSON.stringify(envName) : "";
    const cmd =
      mode === "dry-run"
        ? "npm run dry-run --" + envFlag
        : "npm run deploy --" + envFlag;
    return this.execShell(cmd, targetDir, 240);
  }

  async saveSnapshot(stopAfter = false) {
    return this.exclusive(async () => {
      const container = this.ctx.container;
      if (!container?.running) {
        return {
          ok: true,
          skipped: "not_running",
          snapshotId:
            (await this.ctx.storage.get<string>("snapshotId")) ?? null,
        };
      }
      const snap = await container.snapshotContainer({ name: "workspace" });
      await this.ctx.storage.put("snapshotId", snap.id);
      if (stopAfter) await container.destroy();
      return {
        ok: true,
        snapshotId: snap.id,
        size: snap.size,
        stopped: stopAfter,
      };
    });
  }

  async status() {
    const cfg = await this.getConfig();
    const hasGhToken = Boolean(await this.resolveGitHubToken());
    return {
      running: this.ctx.container?.running ?? false,
      snapshotId: (await this.ctx.storage.get<string>("snapshotId")) ?? null,
      githubTokenReady: hasGhToken,
      cloudflareTokenReady: Boolean(this.env.CLOUDFLARE_API_TOKEN),
      configConfigured: cfg.configured,
      config: cfg.config,
    };
  }

  async alarm() {
    await this.saveSnapshot(true);
  }
}
