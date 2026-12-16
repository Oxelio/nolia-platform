import { finiteResponseLimit } from "@architecture/mcp-execution-contract";

export interface ProtocolResponse {
  readonly status: number;
  readonly contentType?: string;
  readonly challenge?: string;
  readonly body: Buffer;
}

export async function collectFiniteResponse(
  stream: ReadableStream<Uint8Array> | null,
  signal: AbortSignal,
) {
  if (!stream) {
    return Buffer.alloc(0);
  }
  const reader = stream.getReader();
  const stop = () => void reader.cancel().catch(() => undefined);
  signal.addEventListener("abort", stop, { once: true });
  let bytes = 0;
  // A single, bounded allocation avoids retaining both all chunks and a
  // concatenated copy while bytes are pending on the response socket.
  const buffer = Buffer.allocUnsafe(finiteResponseLimit);
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        return buffer.subarray(0, bytes);
      }
      if (value.byteLength > finiteResponseLimit - bytes) {
        throw new Error("SDK response exceeds byte limit");
      }
      buffer.set(value, bytes);
      bytes += value.byteLength;
    }
  } finally {
    signal.removeEventListener("abort", stop);
    await reader.cancel().catch(() => undefined);
    reader.releaseLock();
  }
}
