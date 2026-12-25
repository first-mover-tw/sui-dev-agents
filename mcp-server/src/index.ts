import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { registerBalanceTools } from "./tools/balance.js";
import { registerObjectTools } from "./tools/object.js";
import { registerTransactionTools } from "./tools/transaction.js";
import { registerEventTools } from "./tools/events.js";
import { registerCoinTools } from "./tools/coins.js";
import { registerNetworkTools } from "./tools/network.js";
import { registerNameTools } from "./tools/names.js";
import { registerPackageTools } from "./tools/package.js";
import { registerWalletTools } from "./tools/wallet.js";
import type { WalletDeps } from "./tools/wallet.js";

export function createServer(deps?: Partial<WalletDeps>): McpServer {
  const server = new McpServer({
    name: "sui-dev-mcp",
    version: "1.0.0",
  });

  // Query tools
  registerBalanceTools(server);
  registerObjectTools(server);
  registerTransactionTools(server);
  registerEventTools(server);
  registerCoinTools(server);
  registerNetworkTools(server);
  registerNameTools(server);
  registerPackageTools(server);

  // Wallet tools
  registerWalletTools(server, deps);

  return server;
}

async function main() {
  const server = createServer();
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

// True when this file is the script node was started with, false when it is imported (as
// the smoke test does). Whole paths are compared, as URLs: a file-name comparison started
// the server inside any importer whose name happened to end the same way, and splitting
// argv[1] on "/" never matched on Windows, where the server then exited without a word.
// The real path is tried as well because node resolves a symlinked script to its target.
function startedDirectly(): boolean {
  const script = process.argv[1];
  if (!script) return false;
  if (import.meta.url === pathToFileURL(script).href) return true;
  try {
    return import.meta.url === pathToFileURL(realpathSync(script)).href;
  } catch {
    return false;
  }
}

if (startedDirectly()) {
  main().catch((err) => {
    console.error("Fatal:", err);
    process.exit(1);
  });
}
