// Every Node-side mutation must consume one exact permission inside a durable journal effect.
export function createJourneyTransport(base, fetchImpl = globalThis.fetch) {
  let permission;
  let violated = false;
  const deny = () => {
    violated = true;
    throw new Error("journey_request_scope");
  };
  return {
    assertClean() {
      if (violated) deny();
    },
    async request(input, options = {}) {
      const url = new URL(input);
      const method = options.method || "GET";
      if (url.origin !== base || url.username || url.password || url.hash || options.redirect === "follow") deny();
      const read =
        method === "GET" &&
        options.body === undefined &&
        (url.pathname === "/__fixture/identity" ||
          /^\/api\/admin\/(flows|campaigns|clicks|conversions)(?:\/[1-9]\d*)?$/.test(url.pathname));
      if (!read) {
        if (
          !permission ||
          permission.sent ||
          permission.method !== method ||
          permission.path !== url.pathname + url.search ||
          permission.body !== options.body
        )
          deny();
        permission = { ...permission, sent: true };
      }
      return fetchImpl(url.href, { ...options, redirect: options.redirect || "error" });
    },
    async withWrite(expected, execute) {
      if (permission || violated) deny();
      permission = { ...expected, sent: false };
      try {
        const result = await execute();
        if (!permission.sent) deny();
        return result;
      } finally {
        permission = undefined;
      }
    },
  };
}
