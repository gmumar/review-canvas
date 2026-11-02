import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

/** Forwards raw JSON-RPC between this process's stdio and the running server's /mcp endpoint. Resolves when either side closes. */
export async function bridgeStdio(info: { url: string; token: string }): Promise<void> {
  const stdio = new StdioServerTransport();
  const http = new StreamableHTTPClientTransport(new URL(`${info.url}/mcp`), {
    requestInit: { headers: { Authorization: `Bearer ${info.token}` } },
  });
  await new Promise<void>((resolve, reject) => {
    let done = false;
    const finish = (err?: unknown): void => {
      if (done) return;
      done = true;
      // End the server-side MCP session first, so it does not linger after the bridge exits.
      void http.terminateSession().catch(() => undefined).then(() => Promise.allSettled([stdio.close(), http.close()])).then(() => (err ? reject(err instanceof Error ? err : new Error(String(err))) : resolve()));
    };
    stdio.onmessage = m => { http.send(m).catch(finish); };
    http.onmessage = m => { stdio.send(m).catch(finish); };
    stdio.onclose = () => finish();
    http.onclose = () => finish();
    stdio.onerror = finish;
    http.onerror = finish;
    process.stdin.once('end', () => finish());
    process.stdin.once('close', () => finish());
    Promise.all([stdio.start(), http.start()]).catch(finish);
  });
}
