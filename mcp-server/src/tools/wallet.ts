import { z } from "zod";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { TypeTagSerializer } from "@mysten/sui/bcs";
import type { TypeTag } from "@mysten/sui/bcs";
import type { SuiClientTypes } from "@mysten/sui/client";
import { Transaction, TransactionDataBuilder } from "@mysten/sui/transactions";
import {
  fromBase64, isValidSuiAddress, MOVE_STDLIB_ADDRESS, normalizeSuiAddress, SUI_FRAMEWORK_ADDRESS,
} from "@mysten/sui/utils";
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
  /** The parameter types of a Move function, as the node reports them. */
  moveFunction(packageId: string, module: string, name: string): Promise<SuiClientTypes.OpenSignature[]>;
  dryRun(tx: Transaction, sender: string): Promise<{ txBytes: Uint8Array; dryRun: unknown }>;
  /** The sender's signature over txBytes. Sends nothing; throws when the sender's key cannot be used. */
  sign(txBytes: Uint8Array, sender: string): Promise<string>;
  submit(txBytes: Uint8Array, signature: string): Promise<unknown>;
  now(): number;
  randomHex(): string;
}

async function readChainIdentifier(): Promise<string> {
  // Not core.getChainIdentifier: the client caches that answer, a wrong one included.
  const { response } = await getSuiClient().ledgerService.getServiceInfo({});
  return response.chainId ?? "";
}

async function readMoveFunction(packageId: string, moduleName: string, name: string) {
  const { function: fn } = await getSuiClient().core.getMoveFunction({ packageId, moduleName, name });
  // The client reports an answer without a function as one that takes no parameters.
  if (!fn.name) throw new Error("the node returned no function");
  return fn.parameters;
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
async function sign(txBytes: Uint8Array, sender: string) {
  const keypair = getActiveKeypair();
  if (!keypair || keypair.toSuiAddress() !== sender) throw new Error(`Cannot load keypair for ${sender}`);
  const { signature } = await keypair.signTransaction(txBytes);
  return signature;
}

function submit(txBytes: Uint8Array, signature: string) {
  return getSuiClient().core.executeTransaction({
    transaction: txBytes,
    signatures: [signature],
    include: { effects: true },
  });
}

/**
 * How a submitted transaction went, by the effects in the node's answer and nothing else. The
 * SDK calls an answer without effects a FailedTransaction with status.success false, so neither
 * of those says that the chain refused it. EXECUTED: the effects report success and the rest of
 * the answer agrees. FAILED_ON_CHAIN: the effects report a failure. SUBMITTED: no effects, or an
 * answer that contradicts itself.
 */
export function outcome(result: unknown): { status: "EXECUTED" | "FAILED_ON_CHAIN" | "SUBMITTED"; error: unknown } {
  const answer = (typeof result === "object" && result !== null ? result : {}) as Record<string, any>;
  const tx = answer.Transaction ?? answer.FailedTransaction;
  const seen = tx?.effects?.status;
  if (seen?.success === false) return { status: "FAILED_ON_CHAIN", error: seen.error ?? null };
  const agreed = answer.$kind === "Transaction" && tx?.status?.success === true;
  return { status: seen?.success === true && agreed ? "EXECUTED" : "SUBMITTED", error: null };
}

function realDeps(): WalletDeps {
  return {
    label: getNetwork(),
    chainIdentifier: readChainIdentifier,
    activeAddress: getActiveAddress,
    moveFunction: readMoveFunction,
    dryRun: buildAndDryRun,
    sign,
    submit,
    now: Date.now,
    randomHex: () => randomBytes(4).toString("hex"),
  };
}

const ACTIONS: Record<PendingTx["kind"], string> = {
  transfer: "TRANSFER_SUI",
  call: "MOVE_CALL",
  publish: "PUBLISH_PACKAGE",
};

/**
 * What a dry run was asked for, in the values the transaction was built from. For a call,
 * type_args are canonical type tags and args the shown forms encodeArgument returns.
 */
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
 *
 * On mainnet the line starts by saying so. Claude Code shows a tool's arguments when it asks, and
 * this line is one of them; what a hook adds to the question is not always shown.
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
      variable = ` type_args=${J(facts.type_args)} args=[${facts.args.join(", ")}]`;
      break;
    case "publish":
      fixed = `publish modules=${facts.modules.length} deps=${facts.dependencies.length} sha256=${publishDigest(facts.modules, facts.dependencies)} gas_budget=${facts.gas_budget} ${where}`;
      variable = ` path=${J(facts.package_path)}`;
      break;
  }
  fixed = printable((network === "mainnet" ? "MAINNET (real funds): " : "") + fixed);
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

/**
 * An address somebody is paid at or named by (a transfer's recipient, an address argument of a
 * call), or null unless value is the whole address. A short form is not padded here: one missing
 * digit would become another address, every address is a valid one, and a transfer cannot be
 * taken back.
 */
function toFullAddress(value: string): string | null {
  return /^0x[0-9a-fA-F]{64}$/.test(value) ? value.toLowerCase() : null;
}

/**
 * An amount of SUI in MIST, "too large" for one that does not fit a u64, or null when it cannot
 * be taken exactly. The digits come from the shortest decimal form of the number, never from a
 * product: 1.001 * 1e9 is 1000999999.9999999. Past 15 significant digits that form is not sure
 * to be the number that was typed.
 */
function suiToMist(amount: number): bigint | "too large" | null {
  // String() writes small and large numbers with an exponent: 1e-9, 1.5e+21.
  const parts = /^(\d+)(?:\.(\d+))?(?:e([+-]\d+))?$/.exec(String(amount));
  if (!parts) return null;
  const [, whole, fraction = "", exponent = "0"] = parts;
  const digits = whole + fraction;
  if (digits.replace(/^0+|0+$/g, "").length > 15) return null;
  // The amount is digits * 10^(exponent - fraction.length) SUI; a MIST is 10^-9 of one.
  const shift = Number(exponent) - fraction.length + 9;
  // Below zero the amount has a part smaller than 1 MIST.
  if (shift < 0) return null;
  // (String() writes no number but 0 with only zeros for digits, and 0 without an exponent.)
  // 20 zeros are already past a u64.
  if (shift > 20) return "too large";
  const mist = BigInt(digits) * 10n ** BigInt(shift);
  if (mist >= 1n << 64n) return "too large";
  return mist >= 1n ? mist : null;
}

const isMoveIdentifier = (name: string) => /^([A-Za-z][A-Za-z0-9_]*|_[A-Za-z0-9_]+)$/.test(name);

/**
 * A type argument as the bytes will carry it. Throws unless every address in it is hex: the SDK
 * would look a Move Registry name up while building, and nobody would see the address it got.
 */
function canonicalTypeTag(text: string): string {
  const withAddresses = (tag: TypeTag): TypeTag => {
    if ("vector" in tag) return { vector: withAddresses(tag.vector) };
    if (!("struct" in tag)) return tag;
    const { module, name, typeParams } = tag.struct;
    const address = toAddress(tag.struct.address);
    // The SDK takes any text for a name.
    if (!address || !isMoveIdentifier(module) || !isMoveIdentifier(name)) throw new Error("not a type tag");
    return { struct: { address, module, name, typeParams: typeParams.map(withAddresses) } };
  };
  const parsed = TypeTagSerializer.parseFromStr(text);
  // The parser stops at what it understands: of 0x2::sui::SUI<u8 it keeps 0x2::sui::SUI. Printed
  // back, a tag it read whole is the text again, but for spaces.
  const spaceless = (tag: string) => tag.replace(/\s/g, "");
  if (spaceless(TypeTagSerializer.tagToString(parsed)) !== spaceless(text)) throw new Error("not a type tag");
  return TypeTagSerializer.tagToString(withAddresses(parsed));
}

const TX_CONTEXT = `${SUI_FRAMEWORK_ADDRESS}::tx_context::TxContext`;
const OBJECT_ID = `${SUI_FRAMEWORK_ADDRESS}::object::ID`;
const STRING = `${MOVE_STDLIB_ADDRESS}::string::String`;
const ASCII_STRING = `${MOVE_STDLIB_ADDRESS}::ascii::String`;
const OPTION = `${MOVE_STDLIB_ADDRESS}::option::Option`;

/** The name of a struct type, its address padded like the constants above. */
function structName(typeName: string): string {
  const [address, ...rest] = typeName.split("::");
  return [normalizeSuiAddress(address), ...rest].join("::");
}

function typeText(body: SuiClientTypes.OpenSignatureBody): string {
  switch (body.$kind) {
    case "vector":
      return `vector<${typeText(body.vector)}>`;
    case "datatype": {
      const { typeName, typeParameters } = body.datatype;
      return structName(typeName) + (typeParameters.length ? `<${typeParameters.map(typeText).join(", ")}>` : "");
    }
    case "typeParameter":
      return `type parameter T${body.index}`;
    default:
      return body.$kind;
  }
}

/** A parameter as Move writes it: a reference with its & in front. */
const parameterText = ({ reference, body }: SuiClientTypes.OpenSignature) =>
  (reference === null ? "" : reference === "mutable" ? "&mut " : "&") + typeText(body);

/** Why gas_budget cannot be used, or null. The SDK reports a fraction or a negative only as "Invalid u64". */
const gasBudgetError = (gas_budget: number) =>
  Number.isSafeInteger(gas_budget) && gas_budget > 0 ? null
    // Above this a JSON number no longer says which whole number was meant.
    : Number.isInteger(gas_budget) && gas_budget > Number.MAX_SAFE_INTEGER
      ? `Error: gas_budget is too large: at most ${Number.MAX_SAFE_INTEGER} MIST`
      : "Error: gas_budget must be a whole number of MIST, 1 or more";

const isTxContext = ({ reference, body }: SuiClientTypes.OpenSignature) =>
  reference !== null && body.$kind === "datatype" && structName(body.datatype.typeName) === TX_CONTEXT;

/**
 * Turns the text of one argument into the value its parameter takes, and that value into the form
 * shown to the person approving. Both come from the parsed value, never from the text. Throws
 * when the text is not a value of the type; the text itself stays out of the error.
 */
function encodeArgument(tx: Transaction, { reference, body }: SuiClientTypes.OpenSignature, text: string) {
  const id = () => {
    const address = /^0x/i.test(text) ? toAddress(text) : null;
    if (!address) throw new Error("expected 0x followed by up to 64 hex digits");
    return address;
  };
  const uint = (bits: number) => {
    // 78 digits hold the largest u256; BigInt takes long to read much longer text.
    const value = /^[0-9]{1,78}$/.test(text) ? BigInt(text) : -1n;
    if (value < 0n || value >= 1n << BigInt(bits)) throw new Error("expected decimal digits within the range of the type");
    return value;
  };
  const object = () => {
    const objectId = id();
    return { value: tx.object(objectId), shown: `object ${objectId}` };
  };
  if (reference !== null) return object();

  switch (body.$kind) {
    case "u8":
    case "u16":
    case "u32": {
      const value = Number(uint(Number(body.$kind.slice(1))));
      return { value: tx.pure[body.$kind](value), shown: `${body.$kind} ${value}` };
    }
    case "u64":
    case "u128":
    case "u256": {
      const value = uint(Number(body.$kind.slice(1)));
      return { value: tx.pure[body.$kind](value), shown: `${body.$kind} ${value}` };
    }
    case "bool": {
      if (text !== "true" && text !== "false") throw new Error("expected true or false");
      const value = text === "true";
      return { value: tx.pure.bool(value), shown: `bool ${value}` };
    }
    case "address": {
      // Not id(): an address with a digit missing, padded, is somebody else's, and nothing in the
      // dry run says so. (An object argument that names nothing fails there. An `ID` value is
      // only bytes too, and still padded: 0x6 is how the ids given for it are usually written.)
      const address = toFullAddress(text);
      if (!address) throw new Error("expected 0x followed by all 64 hex digits (a shorter form is not padded here)");
      return { value: tx.pure.address(address), shown: `address ${address}` };
    }
    case "datatype":
      switch (structName(body.datatype.typeName)) {
        case OBJECT_ID: {
          const objectId = id();
          return { value: tx.pure.id(objectId), shown: `id ${objectId}` };
        }
        case STRING:
          // A lone surrogate has no UTF-8 form: the encoder would send another character.
          if (/\p{Surrogate}/u.test(text)) throw new Error("expected well-formed Unicode text");
          return { value: tx.pure.string(text), shown: `string ${printable(JSON.stringify(text))}` };
        case ASCII_STRING:
          if (!/^[\x20-\x7e]*$/.test(text)) throw new Error("expected printable ASCII text");
          return { value: tx.pure.string(text), shown: `ascii ${JSON.stringify(text)}` };
        case OPTION:
          break;
        default:
          return object();
      }
  }
  throw new Error("this tool does not encode values of this type");
}

type VerifiedChain = Extract<ChainCheck, { ok: true }>;

function errorResult(text: string) {
  return { content: [{ type: "text" as const, text }], isError: true };
}

export function registerWalletTools(server: McpServer, overrides: Partial<WalletDeps> = {}) {
  const real = realDeps();
  // Whatever is not replaced stays real. Deps given under other names, or without both signing
  // steps, would leave this server signing with the keystore while its caller thinks otherwise.
  // Only a plain object's own enumerable properties are copied below: the methods of a class
  // instance, or anything inherited, would be left out without a word.
  const proto = typeof overrides === "object" && overrides !== null ? Object.getPrototypeOf(overrides) : undefined;
  if (proto !== Object.prototype && proto !== null) {
    throw new Error("wallet deps: has to be a plain object whose own properties are the deps");
  }
  const given = Object.keys(overrides);
  if (given.length && !(given.every((name) => Object.hasOwn(real, name)) && given.includes("sign") && given.includes("submit"))) {
    throw new Error("wallet deps: every name has to be one of WalletDeps, and sign and submit have to be replaced together");
  }
  const deps: WalletDeps = { ...real, ...overrides };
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
      recipient: z.string().describe("Recipient SUI address: 0x followed by all 64 hex digits"),
      amount: z.number().describe("Amount in SUI (e.g. 1.5), with at most 9 decimals and 15 significant digits"),
    },
    async ({ recipient, amount }) => {
      const address = deps.activeAddress();
      if (!address) {
        return errorResult("Error: No active wallet");
      }
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);

      const to = toFullAddress(recipient);
      if (!to) {
        return errorResult(
          "Error: recipient must be 0x followed by 64 hex digits. A shorter form is refused: " +
          "a missing digit would be padded into another address."
        );
      }
      const amountMist = suiToMist(amount);
      if (amountMist === "too large") {
        return errorResult("Error: amount is too large: at most 18446744073.709551615 SUI (2^64 - 1 MIST).");
      }
      if (amountMist === null) {
        return errorResult(
          "Error: amount must be a positive number of SUI with at most 9 decimals and " +
          "15 significant digits (1 MIST is 0.000000001 SUI)."
        );
      }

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
      type_args: z.array(z.string()).optional().default([]).describe(
        "Type arguments as type tags, e.g. 0x2::sui::SUI. Addresses in hex; Move Registry names (@org/app) are refused"
      ),
      args: z.array(z.string()).optional().default([]).describe(
        "One string per parameter of the function, in order, without the TxContext. Each is encoded by the parameter's type: " +
        "object ids as 0x..., addresses as 0x followed by all 64 hex digits, numbers as decimal digits, true or false, and text for strings. " +
        "Vectors, options and by-value generic parameters are not supported"
      ),
      gas_budget: z.number().optional().default(50_000_000).describe("Gas budget in MIST"),
    },
    async ({ package_id, module, function_name, type_args, args, gas_budget }) => {
      const budgetError = gasBudgetError(gas_budget);
      if (budgetError) return errorResult(budgetError);
      if (!isMoveIdentifier(module)) return errorResult("Error: module is not a Move identifier");
      if (!isMoveIdentifier(function_name)) return errorResult("Error: function_name is not a Move identifier");
      const address = deps.activeAddress();
      if (!address) {
        return errorResult("Error: No active wallet");
      }
      const chain = await verifyNetwork();
      if (!chain.ok) return errorResult(chain.error);

      const packageAddress = toAddress(package_id);
      if (!packageAddress) return errorResult("Error: package_id is not a package address");

      const target = `${packageAddress}::${module}::${function_name}`;
      const typeArguments: string[] = [];
      for (const [i, text] of type_args.entries()) {
        try {
          typeArguments.push(canonicalTypeTag(text));
        } catch {
          return errorResult(`Error: type_args[${i}] is not a type tag with hex addresses and every bracket closed, such as 0x2::coin::Coin<0x2::sui::SUI>`);
        }
      }

      let parameters: SuiClientTypes.OpenSignature[];
      try {
        parameters = await deps.moveFunction(packageAddress, module, function_name);
      } catch (e: any) {
        return errorResult(`Error: could not read ${target} from the node (${e.message})`);
      }
      const last = parameters.at(-1);
      if (last && isTxContext(last)) parameters = parameters.slice(0, -1);
      if (args.length !== parameters.length) {
        return errorResult(`Error: ${target} takes ${parameters.length} argument(s), not ${args.length}`);
      }

      const tx = new Transaction();
      tx.setGasBudget(gas_budget);
      const encoded: ReturnType<typeof encodeArgument>[] = [];
      for (const [i, parameter] of parameters.entries()) {
        try {
          encoded.push(encodeArgument(tx, parameter, args[i]));
        } catch (e: any) {
          return errorResult(`Error: args[${i}] cannot be passed as ${printable(parameterText(parameter))}: ${e.message}`);
        }
      }
      const shownArgs = encoded.map(({ shown }) => shown);
      // In parts, not as target: the SDK splits a target on "::" and drops what is left over, so a
      // name holding "::" would call another function than the summary says.
      tx.moveCall({
        package: packageAddress,
        module,
        function: function_name,
        typeArguments,
        arguments: encoded.map(({ value }) => value),
      });

      return prepare(
        { kind: "call", package: packageAddress, module, function: function_name, type_args: typeArguments, args: shownArgs, gas_budget },
        tx, address, chain, { target, type_args: typeArguments, args: shownArgs, gas_budget }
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
      const budgetError = gasBudgetError(gas_budget);
      if (budgetError) return errorResult(budgetError);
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

      // From the bytes that are signed, so it can be looked up whatever the node answers.
      const digest = TransactionDataBuilder.getDigestFromBytes(pending.txBytes);
      let signature: string;
      try {
        signature = await deps.sign(pending.txBytes, pending.signer);
      } catch (e: any) {
        return errorResult(
          `Execution failed before anything was sent: ${e.message}\nNothing was sent. This pending_id is used up: run the dry run again.`
        );
      }
      try {
        const result = await deps.submit(pending.txBytes, signature);
        const { status, error } = outcome(result);
        const notes = {
          EXECUTED: {},
          FAILED_ON_CHAIN: {
            error,
            note: "The transaction reached the chain and failed there: gas was charged and nothing else changed. This pending_id is used up.",
          },
          SUBMITTED: {
            note: "The node's answer does not say whether the transaction succeeded or failed. Look the digest up before preparing it again.",
          },
        };
        return {
          content: [{
            type: "text" as const,
            text: safeStringify({
              action: ACTIONS[pending.kind], status, pending_id: pending.id, digest,
              network: chain.network, chain_id: chain.chainId, ...notes[status], result,
            }),
          }],
          ...(status === "FAILED_ON_CHAIN" ? { isError: true } : {}),
        };
      } catch (e: any) {
        // The request may have failed on the way, or the node may have answered what the SDK
        // cannot read (it throws on an answer without a transaction or a sender): either way
        // nobody here knows what happened to the transaction.
        return errorResult(
          `Result unknown: sending failed or the node's answer could not be read (${e.message}).\n` +
          `The transaction may still have reached the network: look digest ${digest} up before preparing it again. This pending_id is used up.`
        );
      }
    }
  );
}
