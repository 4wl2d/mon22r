// Runs the built application for `scenario.mjs`, either as the container that would be released or as a plain
// process from `apps/server/dist`. Both get a made-up token, a scratch ledger, and nothing from this shell's
// environment, so real settings cannot leak in.
import { execFile, spawn } from "node:child_process";
import { createHmac } from "node:crypto";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);
const ROOT = resolve(import.meta.dirname, "../..");
/** Shaped like a bot token so nothing treats it as malformed. It opens no real bot. */
const TOKEN = "1000000:pipeline-token-opens-no-real-bot";
const NAME = "mon22r-scenario";
const START_LIMIT_MS = 60_000;

export class AppUnderTest {
  #image;
  #version;
  #settings;
  #port = 0;
  #scratch = null;
  #child = null;
  #output = "";

  /** `image` runs a container. `version` is what /healthz must report. */
  constructor({ image, version, ownerId }) {
    this.#image = image;
    this.#version = version;
    this.#settings = {
      BOT_TOKEN: TOKEN,
      ALLOWED_TELEGRAM_IDS: String(ownerId),
      MINI_APP_URL: "https://ledger.test",
      FX_REFRESH: "off",
    };
  }

  async prepare(stubPort) {
    this.#port = await freePort();
    const host = this.#image === undefined ? "127.0.0.1" : "host.docker.internal";
    this.#settings.TELEGRAM_API_ROOT = `http://${host}:${stubPort}`;
    if (this.#image === undefined) this.#scratch = mkdtempSync(join(tmpdir(), "mon22r-scenario-"));
    else await this.#removeContainer({ volumes: true });
  }

  /** Starts on the ledger the previous run left, and waits until it polls and reports the expected version. */
  async start() {
    if (this.#image === undefined) this.#startProcess();
    else await this.#startContainer();
    const deadline = Date.now() + START_LIMIT_MS;
    let health = "";
    while (Date.now() < deadline && this.#child?.exitCode == null) {
      health = await fetch(this.#url("/healthz")).then(
        (response) => response.text(),
        () => health,
      );
      const { ok, polling, version } = parseJson(health);
      if (ok === true && polling === "ok" && version === this.#version) return;
      await pause(200);
    }
    throw new Error(`The application did not become healthy as ${this.#version}. Last answer: ${health || "none"}`);
  }

  /** What a release does: SIGTERM, then a zero exit code and the last line of a complete stop. */
  async stop() {
    const code = await this.#end("SIGTERM");
    if (code !== 0) throw new Error(`The application stopped with code ${code}`);
    if (!(await this.log()).includes('"message":"stopped"')) throw new Error("The application did not stop cleanly");
  }

  /** The process disappears without a chance to finish. */
  async crash() {
    await this.#end("SIGKILL");
  }

  async log() {
    if (this.#image === undefined) return this.#output;
    const { stdout, stderr } = await run("docker", ["logs", NAME]).catch((error) => error);
    return `${stdout}${stderr}`;
  }

  async cleanUp() {
    if (this.#image !== undefined) await this.#removeContainer({ volumes: true });
    this.#child?.kill("SIGKILL");
    if (this.#scratch !== null) rmSync(this.#scratch, { recursive: true, force: true });
  }

  /** The Mini App's API as one person, with launch data signed the way Telegram signs it. */
  get(path, person) {
    const headers = person === undefined ? {} : { authorization: `tma ${launchData(person)}` };
    return fetch(this.#url(path), { headers });
  }

  /** The probe baked into the image must agree with /healthz. A plain process has none. */
  async waitForOwnProbe() {
    if (this.#image === undefined) return;
    let status = "";
    for (let attempt = 0; attempt < 45 && status !== "healthy"; attempt += 1) {
      if (attempt > 0) await pause(1000);
      ({ stdout: status } = await run("docker", ["inspect", NAME, "--format", "{{.State.Health.Status}}"]));
      status = status.trim();
    }
    if (status !== "healthy") throw new Error(`The image's own health probe says «${status}»`);
  }

  #url(path) {
    return `http://127.0.0.1:${this.#port}${path}`;
  }

  #startProcess() {
    const env = {
      PATH: process.env.PATH,
      ...this.#settings,
      PORT: String(this.#port),
      DATABASE_PATH: join(this.#scratch, "data", "mon22r.sqlite"),
      APP_VERSION: this.#version,
    };
    this.#child = spawn(process.execPath, ["apps/server/dist/main.js"], { cwd: ROOT, env });
    for (const stream of [this.#child.stdout, this.#child.stderr]) {
      stream.on("data", (chunk) => {
        this.#output += chunk;
      });
    }
  }

  /** The same restrictions as in deploy/compose.yml. A new container on the same volumes is what a release does. */
  async #startContainer() {
    await this.#removeContainer({ volumes: false });
    const settings = Object.entries(this.#settings).flatMap(([name, value]) => ["--env", `${name}=${value}`]);
    await run("docker", [
      ...["run", "--detach", "--name", NAME, "--publish", `127.0.0.1:${this.#port}:3000`],
      ...["--read-only", "--tmpfs", "/tmp", "--cap-drop", "ALL", "--security-opt", "no-new-privileges:true"],
      ...["--add-host", "host.docker.internal:host-gateway"],
      ...["--volume", `${NAME}-data:/data`, "--volume", `${NAME}-backups:/backups`],
      ...settings,
      this.#image,
    ]);
  }

  async #end(signal) {
    if (this.#image === undefined) {
      const child = this.#child;
      if (child.exitCode === null) {
        child.kill(signal);
        await once(child, "exit");
      }
      return child.exitCode;
    }
    await run("docker", signal === "SIGTERM" ? ["stop", "-t", "15", NAME] : ["kill", NAME]);
    const { stdout } = await run("docker", ["inspect", NAME, "--format", "{{.State.ExitCode}}"]);
    return Number(stdout);
  }

  async #removeContainer({ volumes }) {
    await run("docker", ["rm", "--force", NAME]).catch(() => undefined);
    if (volumes) await run("docker", ["volume", "rm", "--force", `${NAME}-data`, `${NAME}-backups`]);
  }
}

function launchData(person) {
  // `signature` is for third parties without the bot token. The application only expects it to be there.
  const fields = { auth_date: String(Math.floor(Date.now() / 1000)), signature: "-", user: JSON.stringify(person) };
  const lines = Object.entries(fields).map(([name, value]) => `${name}=${value}`);
  const key = createHmac("sha256", "WebAppData").update(TOKEN).digest();
  const hash = createHmac("sha256", key).update(lines.toSorted().join("\n")).digest("hex");
  return new URLSearchParams({ ...fields, hash }).toString();
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

export async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  server.close();
  await once(server, "close");
  return port;
}

function pause(ms) {
  return new Promise((done) => setTimeout(done, ms));
}
