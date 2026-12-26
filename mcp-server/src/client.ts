import { SuiGrpcClient } from "@mysten/sui/grpc";
import { decodeSuiPrivateKey } from "@mysten/sui/cryptography";
import { Ed25519Keypair } from "@mysten/sui/keypairs/ed25519";
import { Secp256k1Keypair } from "@mysten/sui/keypairs/secp256k1";
import { Secp256r1Keypair } from "@mysten/sui/keypairs/secp256r1";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { homedir } from "node:os";
import { parse as parseYaml } from "./yaml.js";

export type SuiNetwork = "mainnet" | "testnet" | "devnet" | "localnet";

const NETWORK = (process.env.SUI_NETWORK as SuiNetwork) || "testnet";

// Same fullnode URLs serve gRPC. localnet gRPC support unverified — override via SUI_GRPC_URL.
const GRPC_URLS: Record<SuiNetwork, string> = {
  mainnet: "https://fullnode.mainnet.sui.io:443",
  testnet: "https://fullnode.testnet.sui.io:443",
  devnet: "https://fullnode.devnet.sui.io:443",
  localnet: "http://127.0.0.1:9000",
};

// @mysten/sui 3.x throws from the SuiGrpcClient constructor on a bad baseUrl, which would crash this
// module at import with an error the MCP client never sees. Fail with a message that names the variable.
if (process.env.SUI_NETWORK && !Object.keys(GRPC_URLS).includes(process.env.SUI_NETWORK)) {
  throw new Error(
    `Invalid SUI_NETWORK "${process.env.SUI_NETWORK}": expected one of ${Object.keys(GRPC_URLS).join(", ")}`,
  );
}
if (process.env.SUI_GRPC_URL && !(/^https?:\/\//i.test(process.env.SUI_GRPC_URL) && URL.canParse(process.env.SUI_GRPC_URL))) {
  throw new Error(
    `Invalid SUI_GRPC_URL "${process.env.SUI_GRPC_URL}": must be a full http:// or https:// URL, e.g. https://fullnode.testnet.sui.io:443`,
  );
}

// Only point SUI_GRPC_URL at nodes you trust — transaction resolution uses its object data.
const grpcClient = new SuiGrpcClient({
  network: NETWORK,
  baseUrl: process.env.SUI_GRPC_URL || GRPC_URLS[NETWORK],
});

/** gRPC client — sole transport (JSON-RPC removed; deactivated upstream 2026-07-31) */
export function getSuiClient(): SuiGrpcClient {
  return grpcClient;
}

export function getNetwork(): SuiNetwork {
  return NETWORK;
}

/** JSON.stringify replacer that converts BigInt to string (gRPC returns BigInt for numeric fields) */
export function safeStringify(obj: unknown, indent = 2): string {
  // Bytes become one base64 string: as they are, a Uint8Array is written as an object with a
  // key per byte. They are read from the holder, because a Buffer reaches the replacer only
  // after its own toJSON has turned it into an array of numbers.
  return JSON.stringify(obj, function (this: any, key: string, value: unknown) {
    const held = this[key];
    if (held instanceof Uint8Array) return Buffer.from(held.buffer, held.byteOffset, held.byteLength).toString("base64");
    return typeof value === "bigint" ? value.toString() : value;
  }, indent);
}

const SUI_CONFIG_DIR = join(homedir(), ".sui", "sui_config");

/**
 * Read active address from client.yaml config
 */
export function getActiveAddress(): string | null {
  try {
    const configPath = join(SUI_CONFIG_DIR, "client.yaml");
    const raw = readFileSync(configPath, "utf-8");
    const config = parseYaml(raw);
    return config.active_address ?? null;
  } catch {
    return null;
  }
}

/**
 * Load the keypair for the active address from sui.keystore
 */
export function getActiveKeypair(): Ed25519Keypair | Secp256k1Keypair | Secp256r1Keypair | null {
  try {
    const address = getActiveAddress();
    if (!address) return null;

    const keystorePath = join(SUI_CONFIG_DIR, "sui.keystore");
    const keys: string[] = JSON.parse(readFileSync(keystorePath, "utf-8"));

    for (const encodedKey of keys) {
      let keypair: Ed25519Keypair | Secp256k1Keypair | Secp256r1Keypair;
      try {
        // Try bech32 format first (suiprivkey1...)
        const { scheme, secretKey } = decodeSuiPrivateKey(encodedKey);
        switch (scheme) {
          case "ED25519":
            keypair = Ed25519Keypair.fromSecretKey(secretKey);
            break;
          case "Secp256k1":
            keypair = Secp256k1Keypair.fromSecretKey(secretKey);
            break;
          case "Secp256r1":
            keypair = Secp256r1Keypair.fromSecretKey(secretKey);
            break;
          default:
            continue;
        }
      } catch {
        // Legacy base64 format: flag byte + 32-byte secret key
        try {
          const raw = Buffer.from(encodedKey, "base64");
          const flag = raw[0];
          const secret = raw.subarray(1);
          switch (flag) {
            case 0: keypair = Ed25519Keypair.fromSecretKey(secret); break;
            case 1: keypair = Secp256k1Keypair.fromSecretKey(secret); break;
            case 2: keypair = Secp256r1Keypair.fromSecretKey(secret); break;
            default: continue;
          }
        } catch {
          continue;
        }
      }
      if (keypair.toSuiAddress() === address) {
        return keypair;
      }
    }
    return null;
  } catch {
    return null;
  }
}
