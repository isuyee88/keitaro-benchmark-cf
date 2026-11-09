/** Accept zero effective bytes, including transport-created streams, with bounded work. */
export async function emptyProgressionProbeBody(request: Request): Promise<boolean> {
  const length = request.headers.get("content-length");
  if (length !== null && !/^0+$/.test(length)) return false;
  const body = request.body;
  if (body === null) return true;

  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const streamReader = body.getReader();
    reader = streamReader;
    const readEmpty = async () => {
      // Empty chunks alone are not EOF. Bound pathological streams as well as time.
      for (let reads = 0; reads < 8; reads += 1) {
        const chunk = await streamReader.read();
        if (chunk.done) return true;
        if (!(chunk.value instanceof Uint8Array) || chunk.value.byteLength !== 0) return false;
      }
      return false;
    };
    return await Promise.race([
      readEmpty(),
      new Promise<boolean>((resolve) => {
        timer = setTimeout(() => resolve(false), 1000);
      }),
    ]);
  } catch {
    return false;
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (reader) {
      // Cancellation can itself stall or reject; never await it or expose its error.
      void reader.cancel().catch(() => {});
      reader.releaseLock();
    }
  }
}
