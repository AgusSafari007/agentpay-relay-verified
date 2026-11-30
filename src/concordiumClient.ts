// Concordium testnet access via @concordium/web-sdk v12.
//
// Two responsibilities:
//  1. Load the testnet account (address + ed25519 signer) from the local
//     secrets file. The key NEVER leaves this process and is never logged.
//  2. Submit transactions: MCP builder payloads (contract updates to the
//     CIS-8004 / CIS-8 registries), plain CCD transfers (payment fallback),
//     and RegisterData anchors for the audit log.
import fs from "node:fs";
import { createPrivateKey, sign as cryptoSign } from "node:crypto";
import {
  AccountAddress,
  CcdAmount,
  ContractAddress,
  DataBlob,
  Energy,
  Parameter,
  ReceiveName,
  Transaction,
  TransactionExpiry,
  TransactionHash,
  buildBasicAccountSigner,
  type AccountSigner,
  type ConcordiumGRPCClient,
} from "@concordium/web-sdk";
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";
import { config } from "./config.js";

export class SecretsMissingError extends Error {
  constructor(path: string) {
    super(
      `Testnet account secrets not found at ${path}. ` +
        `Complete the wallet setup step first (see STATUS.md): create the ` +
        `Concordium testnet identity + account, then save ` +
        `{ "accountAddress": "<base58>", "signKey": "<ed25519 seed hex>" } there with mode 600.`,
    );
    this.name = "SecretsMissingError";
  }
}

export interface TestnetAccount {
  address: AccountAddress.Type;
  addressString: string;
  signer: AccountSigner;
  /** Raw ed25519 seed hex — in-process only (needed for the CIS-8004
   *  setAgentWallet proof signature). Never logged or persisted elsewhere. */
  signKeyHex: string;
}

let cachedClient: ConcordiumGRPCClient | null = null;

export function getGrpcClient(): ConcordiumGRPCClient {
  if (!cachedClient) {
    cachedClient = new ConcordiumGRPCNodeClient(
      config.grpcHost,
      config.grpcPort,
      credentials.createSsl(),
    );
  }
  return cachedClient;
}

export function loadTestnetAccount(secretsPath: string = config.secretsPath): TestnetAccount {
  if (!fs.existsSync(secretsPath)) throw new SecretsMissingError(secretsPath);
  const raw = JSON.parse(fs.readFileSync(secretsPath, "utf8"));
  if (!raw.accountAddress || !raw.signKey) {
    throw new Error(
      `Secrets file ${secretsPath} must contain { accountAddress, signKey }`,
    );
  }
  const address = AccountAddress.fromBase58(raw.accountAddress);
  return {
    address,
    addressString: raw.accountAddress,
    signer: buildBasicAccountSigner(raw.signKey),
    signKeyHex: raw.signKey,
  };
}

/** Sign arbitrary bytes with a raw ed25519 seed (hex). Used for the
 *  CIS-8004 setAgentWallet canonical-message proof. */
export function signEd25519Raw(seedHex: string, message: Uint8Array): string {
  const seed = Buffer.from(seedHex, "hex");
  if (seed.length !== 32) throw new Error("ed25519 seed must be 32 bytes");
  // PKCS#8 DER prefix for an Ed25519 private key.
  const pkcs8 = Buffer.concat([
    Buffer.from("302e020100300506032b657004220420", "hex"),
    seed,
  ]);
  const key = createPrivateKey({ key: pkcs8, format: "der", type: "pkcs8" });
  return cryptoSign(null, message, key).toString("hex");
}

export interface BuilderPayload {
  contract_address: { index: number; subindex: number };
  receive_name: string;
  parameter_hex: string;
  suggested_energy?: number;
  sender?: string;
}

async function signSubmitWait(
  client: ConcordiumGRPCClient,
  account: TestnetAccount,
  signable: Parameters<typeof Transaction.signAndFinalize>[0],
): Promise<string> {
  const finalized = await Transaction.signAndFinalize(signable, account.signer);
  const hash = await client.sendTransaction(finalized);
  await client.waitForTransactionFinalization(hash);
  return TransactionHash.toHexString(hash);
}

async function nextNonce(client: ConcordiumGRPCClient, account: TestnetAccount) {
  return (await client.getNextAccountNonce(account.address)).nonce;
}

function expiry(minutes = 10): TransactionExpiry.Type {
  return TransactionExpiry.fromDate(new Date(Date.now() + minutes * 60_000));
}

/** Submit a sign-ready payload produced by an Agent Registry MCP builder
 *  tool (build_register, build_set_agent_uri, build_cis8_register, ...). */
export async function submitBuilderPayload(
  client: ConcordiumGRPCClient,
  account: TestnetAccount,
  payload: BuilderPayload,
  amountMicroCcd: bigint = 0n,
): Promise<string> {
  const configured = Transaction.updateContract(
    {
      amount: CcdAmount.fromMicroCcd(amountMicroCcd),
      address: ContractAddress.create(
        BigInt(payload.contract_address.index),
        BigInt(payload.contract_address.subindex),
      ),
      receiveName: ReceiveName.fromString(payload.receive_name),
      message: Parameter.fromHexString(payload.parameter_hex),
    },
    Energy.create(BigInt(payload.suggested_energy ?? 30000)),
  ).addMetadata({
    sender: account.address,
    nonce: await nextNonce(client, account),
    expiry: expiry(),
  }).build();
  return signSubmitWait(client, account, configured);
}

/** Plain CCD transfer — the brief's fallback settlement rail. */
export async function transferCcd(
  client: ConcordiumGRPCClient,
  account: TestnetAccount,
  toAddressBase58: string,
  amountMicroCcd: bigint,
): Promise<string> {
  const configured = Transaction.transfer({
    amount: CcdAmount.fromMicroCcd(amountMicroCcd),
    toAddress: AccountAddress.fromBase58(toAddressBase58),
  }).addMetadata({
    sender: account.address,
    nonce: await nextNonce(client, account),
    expiry: expiry(),
  }).build();
  return signSubmitWait(client, account, configured);
}

/** Anchor arbitrary bytes on-chain as a RegisterData transaction
 *  (used for the audit-log head commitment). */
export async function anchorData(
  client: ConcordiumGRPCClient,
  account: TestnetAccount,
  data: Uint8Array,
): Promise<string> {
  const buffer = new ArrayBuffer(data.length);
  new Uint8Array(buffer).set(data);
  const configured = Transaction.registerData({
    data: new DataBlob(buffer),
  }).addMetadata({
    sender: account.address,
    nonce: await nextNonce(client, account),
    expiry: expiry(),
  }).build();
  return signSubmitWait(client, account, configured);
}

export function explorerTxUrl(txHash: string): string {
  return `${config.explorerBase}/transactions/${txHash}`;
}

export function explorerAccountUrl(address: string): string {
  return `${config.explorerBase}/account/${address}`;
}
