import { z } from "zod";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Transaction } from "@mysten/sui/transactions";
import { getSuiClient, getNetwork, getActiveAddress, getActiveKeypair, safeStringify } from "../client.js";
import type { SuiNetwork } from "../client.js";
import { classifyChain } from "../network-guard.js";
import type { ChainCheck } from "../network-guard.js";
import { PendingStore } from "../pending.js";
import type { PendingTx } from "../pending.js";

/** Everything the wallet tools do outside this process. Tests replace all of it. */
export interface WalletDeps {
  label: SuiNetwork;
  chainIdentifier(): Promise<string>;
  activeAddress(): string | null;
  dryRun(tx: Transaction, sender: string): Promise<{ txBytes: Uint8Array; dryRun: unknown }>;
  signAndSubmit(txBytes: Uint8Array, sender: string): Promise<unknown>;
  now(): number;
  randomHex(): string;
}

async function readChainIdentifier(): Promise<string> {
  // Not core.getChainIdentifier: the client caches that answer, a wrong one included.
  const { response } = await getSuiClient().ledgerService.getServiceInfo({});
  return response.chainId ?? "";
}

async function buildAndDryRun(tx: Transaction, sender: string) {
  // v2 gRPC client supports transaction resolution during build and dry-run via
  // core.simulateTransaction (no JSON-RPC needed for either step).
  const client = getSuiClient();
  tx.setSenderIfNotSet(sender);
  const txBytes = await tx.build({ client });
  const dryRun = await client.core.simulateTransaction({
    transaction: txBytes,
    include: { effects: true, events: true },
  });
  return { txBytes, dryRun };
}

/** Signs the given bytes as they are: nothing is rebuilt or resolved again. */
async function signAndSubmit(txBytes: Uint8Array, sender: string) {
  const keypair = getActiveKeypair();
  if (!keypair || keypair.toSuiAddress() !== sender) throw new Error(`Cannot load keypair for ${sender}`);
  const { signature } = await keypair.signTransaction(txBytes);
  return getSuiClient().core.executeTransaction({
    transaction: txBytes,
    signatures: [signature],
    include: { effects: true },
  });
}

function realDeps(): WalletDeps {
  return {
    label: getNetwork(),
    chainIdentifier: readChainIdentifier,
    activeAddress: getActiveAddress,
    dryRun: buildAndDryRun,
    signAndSubmit,
    now: Date.now,
    randomHex: () => randomBytes(4).toString("hex"),
  };
}

const ACTIONS: Record<PendingTx["kind"], string> = {
  transfer: "TRANSFER_SUI",
  call: "MOVE_CALL",
  publish: "PUBLISH_PACKAGE",
};

type VerifiedChain = Extract<ChainCheck, { ok: true }>;

function errorResult(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

export function registerWalletTools(server: McpServer, overrides: Partial<WalletDeps> = {}) {
  const deps: WalletDeps = { ...realDeps(), ...overrides };
  const store = new PendingStore();
  let verified: VerifiedChain | null = null;

  /** Only a chain id that matches the label is remembered; anything else is looked up again. */
  async function verifyNetwork(): Promise<ChainCheck> {
    if (verified) return verified;
    let chainId: string;
    try {
      chainId = await deps.chainIdentifier();
    } catch (e: any) {
      return { ok: false, error: `Network not verified: could not read the chain id of the ${deps.label} node (${e.message})` };
    }
    const check = classifyChain(deps.label, chainId);
    if (check.ok) verified = check;
    return check;
  }

  /** Simulates tx, keeps its exact bytes for sui_wallet_execute, and describes both. */
  async function prepare(
    kind: PendingTx["kind"], tx: Transaction, signer: string, chain: VerifiedChain, details: Record<string, unknown>
  ) {
    try {
      const { txBytes, dryRun } = await deps.dryRun(tx, signer);
      const { id } = store.add({ kind, network: chain.network, signer, txBytes, createdAt: deps.now() }, deps.randomHex());
      return {
        content: [{
          type: "text" as const,
          text: safeStringify({
            action: ACTIONS[kind], status: "PENDING_APPROVAL", pending_id: id,
            network: chain.network, chain_id: chain.chainId, signer,
            ...details,
            dry_run: dryRun,
            instruction: `To send this exact transaction, call sui_wallet_execute with pending_id="${id}" and confirm_network="${chain.network}". It expires in 10 minutes.`,
          }),
        }],
      };
    } catch (e: any) {
      return errorResult(`Dry-run failed: ${e.message}`);
    }
  }

  server.tool(
    "sui_wallet_status",
    "Show active wallet address, verified network, and SUI balance",
    {},
    async () => {
      const address = deps.activeAddress();
      if (!address) {
        return {
          content: [{ type: "text" as const, text: "Error: No active SUI wallet. Run `sui client active-address` to check." }],
          isError: true,
        };
      }
      const chain = await verifyNetwork();
      if (!chain.ok) {
        // A balance read from a node on some other chain would mislead.
        return {
          content: [{ type: "text" as const, text: safeStringify({ address, network: "unverified", network_error: chain.error }) }],
        };
      }
      const client = getSuiClient();
      const result = await client.core.getBalance({ owner: address, coinType: "0x2::sui::SUI" });
      const bal = result.balance.balance;
      return {
        content: [
          {
            type: "text" as const,
            text: safeStringify({
                address,
                network: chain.network,
                chain_id: chain.chainId,
                sui_balance: `${(Number(bal) / 1e9).toFixed(4)} SUI`,
                raw_balance: bal,
              }),
          },
        ],
      };
    }
  );

  server.tool(
    "sui_wallet_transfer",
    "Dry-run a SUI transfer to a recipient. Signs nothing: returns the simulation and a pending_id that sui_wallet_execute sends.",
    {
      recipient: z.string().describe("Recipient SUI address"),
      amount: z.number().describe("Amount in SUI (e.g. 1.5)"),
    },
    async ({ recipient, amount }) => {
      const address = deps.activeAddress();
      if (!address) {
        return errorResult("Error: No active wallet");
      }
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);

      const amountMist = Math.floor(amount * 1e9);
      const tx = new Transaction();
      const [coin] = tx.splitCoins(tx.gas, [amountMist]);
      tx.transferObjects([coin], recipient);

      return prepare("transfer", tx, address, chain, {
        from: address, to: recipient, amount: `${amount} SUI (${amountMist} MIST)`,
      });
    }
  );

  server.tool(
    "sui_wallet_call",
    "Dry-run a Move function call. Signs nothing: returns the simulation and a pending_id that sui_wallet_execute sends.",
    {
      package_id: z.string().describe("Package ID"),
      module: z.string().describe("Module name"),
      function_name: z.string().describe("Function name"),
      type_args: z.array(z.string()).optional().default([]).describe("Type arguments"),
      args: z.array(z.string()).optional().default([]).describe("Function arguments"),
      gas_budget: z.number().optional().default(50_000_000).describe("Gas budget in MIST"),
    },
    async ({ package_id, module, function_name, type_args, args, gas_budget }) => {
      const address = deps.activeAddress();
      if (!address) {
        return errorResult("Error: No active wallet");
      }
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);

      const target = `${package_id}::${module}::${function_name}` as `${string}::${string}::${string}`;
      const tx = new Transaction();
      tx.setGasBudget(gas_budget);
      tx.moveCall({
        target,
        typeArguments: type_args,
        arguments: args.map((a) => a.startsWith("0x") ? tx.object(a) : tx.pure.string(a)),
      });

      return prepare("call", tx, address, chain, { target, type_args, args, gas_budget });
    }
  );

  server.tool(
    "sui_wallet_publish",
    "Build a Move package with the CLI and dry-run its publish. Signs nothing: returns the simulation and a pending_id that sui_wallet_execute sends.",
    {
      package_path: z.string().describe("Path to Move package directory"),
      gas_budget: z.number().optional().default(2_000_000_000).describe(
        "Gas budget in MIST. Since Protocol 143 every Publish/Upgrade command is charged up front: " +
        "1_000_000_000 + 10_000_000 per module + 10_000_000 per listed dependency MIST, on top of computation and storage; " +
        "a budget below the minimum budget plus that charge is rejected with GasBudgetTooLow. " +
        "Default 2 SUI fits a small package; raise it for many modules or a large package, or lower it for a tiny one (charge + normal gas)."
      ),
    },
    async ({ package_path, gas_budget }) => {
      const address = deps.activeAddress();
      if (!address) {
        return errorResult("Error: No active wallet");
      }
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);

      const buildArgs = ["move", "build", "--dump-bytecode-as-base64", "--path", package_path];

      let buildOutput: { modules: string[]; dependencies: string[] };
      try {
        const raw = execFileSync("sui", buildArgs, { encoding: "utf-8", timeout: 60_000 }).trim();
        buildOutput = JSON.parse(raw);
      } catch (e: any) {
        return { content: [{ type: "text" as const, text: `Build failed: ${e.stderr || e.message}` }], isError: true };
      }

      const tx = new Transaction();
      tx.setGasBudget(gas_budget);
      const [upgradeCap] = tx.publish({
        modules: buildOutput.modules,
        dependencies: buildOutput.dependencies,
      });
      tx.transferObjects([upgradeCap], address);

      return prepare("publish", tx, address, chain, {
        package_path, gas_budget, modules_count: buildOutput.modules.length,
      });
    }
  );

  server.registerTool(
    "sui_wallet_execute",
    {
      description:
        "Sign and submit, with the active wallet, the exact transaction an earlier wallet dry run simulated. " +
        "A person has to approve every call.",
      inputSchema: {
        pending_id: z.string().describe("pending_id from the dry run of the transaction to send"),
        confirm_network: z.enum(["mainnet", "testnet", "devnet", "localnet"]).describe(
          "Network the transaction goes to; must be the one this server is connected to"
        ),
      },
      // Claude Code always asks a person before a tool that carries this.
      _meta: { "anthropic/requiresUserInteraction": true },
    },
    async ({ pending_id, confirm_network }) => {
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);
      if (confirm_network !== chain.network) {
        return errorResult(
          `confirm_network is ${confirm_network}, but this server is connected to ${chain.network}. Nothing was signed.`
        );
      }

      const pending = store.take(pending_id, deps.now());
      if ("error" in pending) return errorResult(pending.error);
      if (pending.network !== chain.network) {
        return errorResult(`This transaction was simulated on ${pending.network}, not ${chain.network}. Nothing was signed.`);
      }
      const address = deps.activeAddress();
      if (pending.signer !== address) {
        return errorResult(
          `This transaction was simulated for ${pending.signer}, but the active address is now ${address ?? "not set"}. ` +
          "Nothing was signed; run the dry run again."
        );
      }

      try {
        const result = await deps.signAndSubmit(pending.txBytes, pending.signer);
        return {
          content: [{
            type: "text" as const,
            text: safeStringify({
              action: ACTIONS[pending.kind], status: "EXECUTED", pending_id: pending.id,
              network: chain.network, chain_id: chain.chainId, result,
            }),
          }],
        };
      } catch (e: any) {
        return errorResult(
          `Execution failed: ${e.message}\nThe transaction may still have reached the network: check the wallet before preparing it again.`
        );
      }
    }
  );
}
