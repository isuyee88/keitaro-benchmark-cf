// Wrangler sends this message only after its owned proxy has bound the port.
// HTTP health alone cannot establish who owns a released loopback port.
export function waitForOwnedPreview(child, port, timeoutMs = 70_000) {
  return new Promise((resolve, reject) => {
    const finish = (error) => {
      clearTimeout(timer);
      child.off("message", message);
      child.off("error", stopped);
      child.off("exit", stopped);
      if (error) reject(new Error(`Stage blocked: ${error}`));
      else resolve();
    };
    const stopped = () => finish("owned Wrangler stopped before readiness");
    const message = (raw) => {
      let value;
      try {
        value = typeof raw === "string" ? JSON.parse(raw) : raw;
      } catch {
        return;
      }
      if (value?.event !== "DEV_SERVER_READY") return;
      finish(
        value.ip === "127.0.0.1" && value.port === port
          ? undefined
          : "owned Wrangler endpoint differs from requested loopback endpoint",
      );
    };
    const timer = setTimeout(() => finish("owned Wrangler readiness timed out"), timeoutMs);
    child.on("message", message);
    child.once("error", stopped);
    child.once("exit", stopped);
  });
}
