import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import test from "node:test";
import { waitForOwnedPreview } from "./remote-preview-ready.mjs";

test("owned Wrangler IPC must identify the requested loopback endpoint", async () => {
  const child = new EventEmitter();
  const ready = waitForOwnedPreview(child, 8814, 100);
  child.emit("message", JSON.stringify({ event: "DEV_SERVER_READY", ip: "127.0.0.1", port: 8814 }));
  await ready;
  assert.equal(child.listenerCount("message"), 0);
});

test("an impostor HTTP health response cannot replace owned readiness", async () => {
  const child = new EventEmitter();
  const ready = waitForOwnedPreview(child, 8814, 10);
  child.emit("message", { status: "ok", db: "1.60.0" });
  await assert.rejects(ready, /owned Wrangler readiness timed out/);
});

test("owned readiness rejects an unexpected endpoint before credentials", async () => {
  for (const endpoint of [
    { ip: "0.0.0.0", port: 8814 },
    { ip: "127.0.0.1", port: 8815 },
  ]) {
    const child = new EventEmitter();
    const ready = waitForOwnedPreview(child, 8814, 100);
    child.emit("message", JSON.stringify({ event: "DEV_SERVER_READY", ...endpoint }));
    await assert.rejects(ready, /owned Wrangler endpoint differs/);
  }
});

test("owned preview exit or error fails closed", async () => {
  for (const event of ["error", "exit"]) {
    const child = new EventEmitter();
    const ready = waitForOwnedPreview(child, 8814, 100);
    child.emit(event, new Error("private details"));
    await assert.rejects(ready, /owned Wrangler stopped before readiness/);
  }
});
