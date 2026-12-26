import { z } from "zod";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { Transaction } from "@mysten/sui/transactions";
import { fromBase64, isValidSuiAddress, normalizeSuiAddress } from "@mysten/sui/utils";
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

/** What a dry run was asked for, in the values the transaction was built from. */
export type TxFacts =
  | { kind: "transfer"; amountMist: bigint; recipient: string }
  | { kind: "call"; package: string; module: string; function: string; type_args: string[]; args: string[]; gas_budget: number }
  | { kind: "publish"; package_path: string; modules: string[]; dependencies: string[]; gas_budget: number };

const SUMMARY_MAX = 600;
const SUMMARY_KEPT = 540;

const sha256Start = (...parts: (string | Uint8Array)[]) => {
  const hash = createHash("sha256");
  for (const part of parts) hash.update(part);
  return hash.digest("hex").slice(0, 16);
};

/**
 * What a publish puts on chain, as a digest. Hashed, in this order: the number of modules, then
 * for each module in build order its length and its compiled bytes (base64 decoded), then each
 * dependency id in build order as the 66 ASCII characters of its 0x + 64 hex form. Numbers are
 * 4 bytes, big endian. The count and lengths say where the modules end and the ids begin.
 */
function publishDigest(modules: string[], dependencies: string[]): string {
  const u32 = (n: number) => {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(n);
    return bytes;
  };
  const code = modules.map((m) => fromBase64(m));
  return sha256Start(u32(code.length), ...code.flatMap((bytes) => [u32(bytes.length), bytes]), ...dependencies);
}

const printable = (text: string) =>
  text.replace(/[^\x20-\x7e]/gu, (c) => `\\u{${c.codePointAt(0)!.toString(16)}}`);

/**
 * The line a person approves and sui_wallet_execute has to repeat. Always one line of printable
 * ASCII: other characters become \u{hex}, and a long line is cut and ends with a digest of all
 * of it, so two transactions that differ behind the cut do not get the same line. Text of any
 * length comes last, so that the cut never takes the target, the signer or the network.
 */
export function transactionSummary(facts: TxFacts, signer: string, network: SuiNetwork): string {
  const J = JSON.stringify;
  const where = `from ${signer} on ${network}`;
  let fixed: string;
  let variable = "";
  switch (facts.kind) {
    case "transfer":
      fixed = `transfer ${facts.amountMist} MIST to ${facts.recipient} ${where}`;
      break;
    case "call":
      fixed = `call ${facts.package}::${facts.module}::${facts.function} gas_budget=${facts.gas_budget} ${where}`;
      variable = ` type_args=${J(facts.type_args)} args=${J(facts.args)}`;
      break;
    case "publish":
      fixed = `publish modules=${facts.modules.length} deps=${facts.dependencies.length} sha256=${publishDigest(facts.modules, facts.dependencies)} gas_budget=${facts.gas_budget} ${where}`;
      variable = ` path=${J(facts.package_path)}`;
      break;
  }
  fixed = printable(fixed);
  if (fixed.length > SUMMARY_KEPT) throw new Error("the module or function name is too long to show in full for approval");
  const line = fixed + printable(variable);
  if (line.length <= SUMMARY_MAX) return line;
  return `${line.slice(0, SUMMARY_KEPT)} ...(cut ${line.length - SUMMARY_KEPT} more) sha256=${sha256Start(line)}`;
}

/** The 0x + 64 hex digits form, or null when value is not an address: normalizeSuiAddress pads anything, "" included. */
function toAddress(value: string): string | null {
  const address = normalizeSuiAddress(value);
  return /^(0x)?$/i.test(value) || !isValidSuiAddress(address) ? null : address;
}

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
    facts: TxFacts, tx: Transaction, signer: string, chain: VerifiedChain, details: Record<string, unknown>
  ) {
    const signerAddress = toAddress(signer);
    if (!signerAddress) return errorResult("Error: the active address is not a Sui address");
    const { kind } = facts;
    try {
      const summary = transactionSummary(facts, signerAddress, chain.network);
      const { txBytes, dryRun } = await deps.dryRun(tx, signer);
      const { id } = store.add({ kind, network: chain.network, signer, txBytes, summary, createdAt: deps.now() }, deps.randomHex());
      return {
        content: [{
          type: "text" as const,
          text: safeStringify({
            action: ACTIONS[kind], status: "PENDING_APPROVAL", pending_id: id, summary,
            network: chain.network, chain_id: chain.chainId, signer,
            ...details,
            dry_run: dryRun,
            instruction: `To send this exact transaction, call sui_wallet_execute with pending_id="${id}", confirm_network="${chain.network}" and confirm_summary set to the summary field of this result, copied exactly. It expires in 10 minutes.`,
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

      const to = toAddress(recipient);
      if (!to) return errorResult("Error: recipient is not a Sui address");

      const amountMist = BigInt(Math.floor(amount * 1e9));
      const tx = new Transaction();
      const [coin] = tx.splitCoins(tx.gas, [amountMist]);
      tx.transferObjects([coin], to);

      return prepare({ kind: "transfer", amountMist, recipient: to }, tx, address, chain, {
        from: address, to, amount: `${amount} SUI (${amountMist} MIST)`,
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

      const packageAddress = toAddress(package_id);
      if (!packageAddress) return errorResult("Error: package_id is not a package address");

      const target = `${packageAddress}::${module}::${function_name}`;
      const tx = new Transaction();
      tx.setGasBudget(gas_budget);
      // In parts, not as target: the SDK splits a target on "::" and drops what is left over, so a
      // name holding "::" would call another function than the summary says.
      tx.moveCall({
        package: packageAddress,
        module,
        function: function_name,
        typeArguments: type_args,
        arguments: args.map((a) => a.startsWith("0x") ? tx.object(a) : tx.pure.string(a)),
      });

      return prepare(
        { kind: "call", package: packageAddress, module, function: function_name, type_args, args, gas_budget },
        tx, address, chain, { target, type_args, args, gas_budget }
      );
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

      const { modules } = buildOutput;
      const dependencies: string[] = [];
      for (const id of buildOutput.dependencies) {
        const dependency = toAddress(id);
        if (!dependency) return errorResult("Error: the build output holds a dependency that is not a package address");
        dependencies.push(dependency);
      }

      const tx = new Transaction();
      tx.setGasBudget(gas_budget);
      const [upgradeCap] = tx.publish({ modules, dependencies });
      tx.transferObjects([upgradeCap], address);

      return prepare({ kind: "publish", package_path, modules, dependencies, gas_budget }, tx, address, chain, {
        package_path, gas_budget, modules_count: modules.length, dependencies,
      });
    }
  );

  server.registerTool(
    "sui_wallet_execute",
    {
      description:
        "Sign and submit, with the active wallet, the exact transaction an earlier wallet dry run simulated. " +
        "The call repeats the summary of that dry run, so that the person approving it sees what is signed. " +
        "A person has to approve every call.",
      inputSchema: {
        pending_id: z.string().describe("pending_id from the dry run of the transaction to send"),
        confirm_network: z.enum(["mainnet", "testnet", "devnet", "localnet"]).describe(
          "Network the transaction goes to; must be the one this server is connected to"
        ),
        confirm_summary: z.string().describe(
          "The summary field of the dry-run result, copied exactly. The server refuses to sign if it differs from the transaction behind pending_id"
        ),
      },
      // Claude Code always asks a person before a tool that carries this.
      _meta: { "anthropic/requiresUserInteraction": true },
    },
    async ({ pending_id, confirm_network, confirm_summary }) => {
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);
      if (confirm_network !== chain.network) {
        return errorResult(
          `confirm_network is ${confirm_network}, but this server is connected to ${chain.network}. Nothing was signed.`
        );
      }

      // Compared before the entry is taken, so a wrong summary does not use it up. No await in between.
      const now = deps.now();
      const waiting = store.peek(pending_id, now);
      if ("error" in waiting) return errorResult(waiting.error);
      if (confirm_summary !== waiting.summary) {
        // The stored summary stays out of the error, or a wrong guess would be answered with the right line.
        return errorResult(
          "confirm_summary does not match the transaction this pending_id stands for. Nothing was signed. " +
          "Copy the summary field of the dry-run result exactly."
        );
      }
      const pending = store.take(pending_id, now);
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
