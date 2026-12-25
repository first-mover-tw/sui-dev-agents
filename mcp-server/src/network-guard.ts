import type { SuiNetwork } from "./client.js";

/** Chain ids as the gRPC service reports them (base58 genesis checkpoint digest). */
const MAINNET_CHAIN_ID = "4btiuiMPvEENsttpZC7CZ53DruC3MAgfznDbASZ7DR6S";
const TESTNET_CHAIN_ID = "69WiPg3DAQiwdxfncX6wYQ2siKwAe6L9BZthQea3JNMD";

export type ChainCheck =
  | { ok: true; network: SuiNetwork; chainId: string }
  | { ok: false; error: string };

/**
 * Whether the node's chain id agrees with the network this server is labelled with.
 * mainnet and testnet have one id each. devnet and localnet get a new one whenever they are
 * reset, so for them it only has to be neither of those two.
 */
export function classifyChain(label: SuiNetwork, chainIdentifier: string): ChainCheck {
  const known =
    chainIdentifier === MAINNET_CHAIN_ID ? "mainnet" : chainIdentifier === TESTNET_CHAIN_ID ? "testnet" : null;
  const ok = label === "mainnet" || label === "testnet" ? known === label : known === null && !!chainIdentifier;
  if (ok) return { ok: true, network: label, chainId: chainIdentifier };
  return {
    ok: false,
    error:
      `Network mismatch: this server is set to ${label}, but its node reports chain id ` +
      `${chainIdentifier || "(none)"}${known ? ` (${known})` : ""}. Check SUI_NETWORK and SUI_GRPC_URL.`,
  };
}
