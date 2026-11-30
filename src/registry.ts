// Agent registration against the CIS-8004 Agent Registry (+ CIS-8
// cross-chain binding), driven by the hosted Agent Registry MCP server.
//
// Flow per agent (all payloads built by MCP, signed + submitted here):
//   contract_info            -> verify the testnet registry instance
//   build_agent_card         -> canonical Agent Card JSON (+ sha256)
//   build_register           -> mint the agent NFT (preliminary card hash)
//   agents_by_owner (diff)   -> learn the new token_id
//   build_agent_card         -> rebuild card with token_id / token_address
//   build_set_agent_uri      -> pin the final card hash on-chain
//   build_set_agent_wallet   -> set agentWallet (ed25519 proof signature)
//   build_cis8_register      -> bind the agent's historical EVM key (proof
//                               signed by that EVM key, ethereum-personal-sign)
// The Agent Card bytes we save to cards/<slug>.json are exactly the bytes
// whose SHA-256 is pinned on-chain; they must be hosted unchanged at
// agent_uri before verify_agent_card(fetch=true) can pass.
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import type { ethers } from "ethers";
import type { ConcordiumGRPCClient } from "@concordium/web-sdk";
import type { McpClient } from "./mcpClient.js";
import { config } from "./config.js";
import {
  submitBuilderPayload,
  signEd25519Raw,
  type BuilderPayload,
  type TestnetAccount,
} from "./concordiumClient.js";
import type { AgentDefinition, RegisteredAgent } from "./agents.js";

const log = (...a: unknown[]) => console.log("[registry]", ...a);
const sha256Hex = (data: string) => createHash("sha256").update(data, "utf8").digest("hex");

export function extractCardJson(built: any): { cardJson: string; toolHash: string | null } {
  const candidate = built?.agent_card ?? built?.card ?? built?.agentCard ?? built;
  let cardJson: string;
  if (typeof candidate === "string") cardJson = candidate;
  // The hosted MCP returns { agent_card_json: "<the card, as a JSON string>",
  // metadata_hash_hex, ... } — the card is the inner string, NOT the wrapper.
  else if (typeof candidate?.agent_card_json === "string") cardJson = candidate.agent_card_json;
  else if (typeof built?.agent_card_json === "string") cardJson = built.agent_card_json;
  else if (typeof candidate?.json === "string") cardJson = candidate.json;
  else cardJson = JSON.stringify(candidate);
  const toolHash =
    built?.sha256 ?? built?.metadata_hash_hex ?? built?.hash ?? candidate?.sha256 ?? null;
  return { cardJson, toolHash };
}

function extractHex(obj: any, keys: string[]): string {
  for (const k of keys) {
    if (typeof obj?.[k] === "string" && obj[k]) return obj[k].replace(/^0x/, "");
  }
  throw new Error(`None of ${keys.join("/")} found in MCP result: ${JSON.stringify(obj).slice(0, 200)}`);
}

async function ownedTokenIds(mcp: McpClient, owner: string): Promise<string[]> {
  const res: any = await mcp.callTool("agents_by_owner", {
    owner_account: owner,
    network: config.network,
  });
  const list: any[] = Array.isArray(res) ? res : res?.agents ?? res?.token_ids ?? [];
  return list
    .map((a) => (typeof a === "object" ? a.token_id ?? a.tokenId ?? a.id : a))
    .filter((v) => v !== undefined && v !== null)
    .map(String);
}

export async function registerAgent(
  mcp: McpClient,
  client: ConcordiumGRPCClient,
  account: TestnetAccount,
  def: AgentDefinition,
  { evmWallet = null }: { evmWallet?: ethers.Wallet | null } = {},
): Promise<RegisteredAgent> {
  const txHashes: Record<string, string> = {};
  const agentUri = `${config.cardBaseUrl}/${def.slug}.json`;
  const sender = account.addressString;
  const net = { network: config.network };

  // 0. Confirm we are talking to the expected testnet registry instance.
  const info: any = await mcp.callTool("contract_info", net);
  log(`registry: CIS-8004 <${info.cis8004_contract.index},${info.cis8004_contract.subindex}> CIS-8 <${info.cis8_contract.index},${info.cis8_contract.subindex}> on ${info.network}`);

  // 1. Preliminary Agent Card (token_id unknown pre-mint).
  const builtCard: any = await mcp.callTool("build_agent_card", {
    name: def.name,
    description: def.description,
    agent_uri: agentUri,
    owner_account: sender,
    agent_wallet: sender,
    token_id: null,
    ...net,
  });
  const preliminary = extractCardJson(builtCard);
  fs.mkdirSync(config.cardsDir, { recursive: true });
  const cardPath = path.join(config.cardsDir, `${def.slug}.json`);
  fs.writeFileSync(cardPath, preliminary.cardJson);
  const preliminaryHash = sha256Hex(preliminary.cardJson);
  if (preliminary.toolHash && preliminary.toolHash !== preliminaryHash) {
    log(`note: tool-reported card hash ${preliminary.toolHash} != sha256(saved bytes) ${preliminaryHash}; the saved-bytes hash is pinned (it is what will be served).`);
  }
  log(`${def.slug}: card written to ${cardPath}, sha256 ${preliminaryHash}`);

  // 2. Mint the agent NFT with the preliminary card pinned.
  const before = await ownedTokenIds(mcp, sender);
  const registerPayload = await mcp.callTool<BuilderPayload>("build_register", {
    sender,
    agent_uri: agentUri,
    metadata_hash_hex: preliminaryHash,
    ...net,
  });
  txHashes.register = await submitBuilderPayload(client, account, registerPayload);
  log(`${def.slug}: register tx ${txHashes.register}`);

  const after = await ownedTokenIds(mcp, sender);
  const fresh = after.filter((id) => !before.includes(id));
  if (!fresh.length) {
    throw new Error(`Could not identify the new token_id for ${def.slug} (owned before=${before}, after=${after})`);
  }
  const tokenId = fresh.sort((a, b) => Number(a) - Number(b))[fresh.length - 1];
  log(`${def.slug}: token_id ${tokenId}`);

  // 3. Final card with token_id / token_address injected; re-pin if changed.
  const tokenAddressRes: any = await mcp.callTool("token_address", {
    contract_index: info.cis8004_contract.index,
    contract_subindex: info.cis8004_contract.subindex ?? 0,
    token_id: tokenId,
  });
  const tokenAddress =
    typeof tokenAddressRes === "string"
      ? tokenAddressRes
      : tokenAddressRes?.token_address ?? tokenAddressRes?.address ?? null;

  const builtFinal: any = await mcp.callTool("build_agent_card", {
    name: def.name,
    description: def.description,
    agent_uri: agentUri,
    owner_account: sender,
    agent_wallet: sender,
    token_id: tokenId,
    ...net,
  });
  const finalCard = extractCardJson(builtFinal);
  const finalHash = sha256Hex(finalCard.cardJson);
  if (finalHash !== preliminaryHash) {
    fs.writeFileSync(cardPath, finalCard.cardJson);
    const setUriPayload = await mcp.callTool<BuilderPayload>("build_set_agent_uri", {
      token_id: tokenId,
      agent_uri: agentUri,
      metadata_hash_hex: finalHash,
      sender,
      ...net,
    });
    txHashes.setAgentUri = await submitBuilderPayload(client, account, setUriPayload);
    log(`${def.slug}: final card pinned, setAgentURI tx ${txHashes.setAgentUri}`);
  }

  // 4. agentWallet: payments route to the owner account. The registry
  //    returns null for an unset wallet, so set it explicitly — this
  //    needs the new wallet's ed25519 signature over canonical bytes.
  const walletRes: any = await mcp.callTool("get_agent_wallet", {
    token_id: tokenId,
    ...net,
  });
  const currentWallet =
    typeof walletRes === "string" ? walletRes : walletRes?.agent_wallet ?? walletRes?.wallet ?? null;
  if (currentWallet !== sender) {
    const deadline = Date.now() + 15 * 60_000;
    const canon: any = await mcp.callTool("set_agent_wallet_canonical_bytes", {
      token_id: tokenId,
      new_wallet: sender,
      deadline_unix_ms: deadline,
      ...net,
    });
    const canonicalHex = extractHex(canon, ["canonical_bytes_hex", "bytes_hex", "hex", "canonical_bytes"]);
    const signature = signEd25519Raw(account.signKeyHex, Buffer.from(canonicalHex, "hex"));
    const setWalletPayload = await mcp.callTool<BuilderPayload>("build_set_agent_wallet", {
      token_id: tokenId,
      new_wallet: sender,
      deadline_unix_ms: deadline,
      signature_hex: signature,
      sender,
      ...net,
    });
    txHashes.setAgentWallet = await submitBuilderPayload(client, account, setWalletPayload);
    log(`${def.slug}: agentWallet set to owner, tx ${txHashes.setAgentWallet}`);
  }

  // 5. CIS-8: bind the agent's historical EVM key to this Concordium
  //    account (proof = ethereum-personal-sign over the canonical bytes).
  let evmAddress: string | null = null;
  if (evmWallet) {
    evmAddress = evmWallet.address;
    const namespace = "eip155:11155111"; // Ethereum Sepolia — where AgentPay Relay settled
    const publicKeyHex = evmWallet.signingKey.publicKey.replace(/^0x/, "");
    const canon: any = await mcp.callTool("build_cis8_canonical_bytes", {
      concordium_account: sender,
      external_namespace: namespace,
      external_key_namespace: namespace,
      external_key_type: "secp256k1-uncompressed",
      external_public_key_hex: publicKeyHex,
      proof_scheme: "ethereum-personal-sign",
      ...net,
    });
    const canonicalHex = extractHex(canon, ["canonical_bytes_hex", "bytes_hex", "hex", "canonical_bytes"]);
    const signatureHex = (await evmWallet.signMessage(Buffer.from(canonicalHex, "hex"))).replace(/^0x/, "");
    const cis8Payload = await mcp.callTool<BuilderPayload>("build_cis8_register", {
      external_key: {
        namespace,
        key_type: "secp256k1-uncompressed",
        public_key_hex: publicKeyHex,
      },
      proof: { scheme: "ethereum-personal-sign", signature_hex: signatureHex },
      sender,
      ...net,
    });
    txHashes.cis8Register = await submitBuilderPayload(client, account, cis8Payload);
    log(`${def.slug}: CIS-8 binding for EVM ${evmAddress}, tx ${txHashes.cis8Register}`);
  }

  return {
    slug: def.slug,
    role: def.role,
    tokenId,
    tokenAddress,
    agentUri,
    cardHash: finalHash,
    agentWallet: sender,
    evmAddress,
    txHashes,
    registeredAt: new Date().toISOString(),
  };
}
