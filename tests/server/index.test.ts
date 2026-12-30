import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { createServer, type AddressInfo } from "node:net";
import { test } from "node:test";

/** A loopback port that was free a moment ago. */
async function freePort() {
  const server = createServer().listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address() as AddressInfo;
  server.close();
  await once(server, "close");
  return port;
}

for (const [name, hostSetting] of [
  ["an empty HOST", { HOST: "" }],
  ["an unset HOST", {}],
] as const) {
  test(`${name} binds loopback`, async (t) => {
    const port = await freePort();
    // No .env, so only these settings reach the server.
    const child = spawn(process.execPath, ["--import", "tsx", "server/index.ts"], {
      cwd: new URL("../..", import.meta.url),
      env: { ...hostSetting, PORT: String(port), DOTENV_CONFIG_PATH: "/dev/null" },
      timeout: 30_000,
    });
    t.after(async () => {
      if (child.exitCode === null) {
        child.kill();
        await once(child, "exit");
      }
    });
    let output = "";
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    const listening = new Promise<string>((resolve, reject) => {
      child.stdout.on("data", (chunk) => {
        output += chunk;
        if (output.includes("\n")) {
          resolve(output);
        }
      });
      child.on("exit", () => reject(new Error(`The API exited: ${output}`)));
    });
    // The line prints server.address(), the address the server actually bound.
    assert.equal(await listening, `API listening on 127.0.0.1:${port}\n`);
    assert.equal((await fetch(`http://127.0.0.1:${port}/api/health`)).status, 200);
  });
}
