// CLI: create the first TESTNET account for the recovered identity
// object, by deploying credential 0 on-chain (official developer path).
//
// Inputs (all mode-600, outside the repo):
//   secrets/identity-object.json  — Versioned { v, value } identity object
//                                   issued by the testnet IP (recovered via
//                                   scripts/recoverIdentity.ts)
//   secrets/identity-secrets.json — idCredSec / prfKey / blindingRandomness
//
// A fresh ed25519 keypair is generated for the account; its seed becomes
// the `signKey` the build expects. Output:
//   secrets/testnet-account.json  — { accountAddress, signKey } mode 600
//
// Secret values are NEVER printed — only the public account address and
// the deployment transaction hash are reported.
import fs from "node:fs";
import path from "node:path";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import {
  AccountAddress,
  AttributesKeys,
  TransactionExpiry,
  TransactionHash,
  createCredentialPayloadNoSeed,
  getAccountAddress,
  serializeCredentialDeploymentPayload,
  signCredentialTransaction,
  type ArInfo,
  type IdentityObjectV1,
  type IpInfo,
} from "@concordium/web-sdk";
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";
import { config } from "../src/config.js";

const secretsDir = path.dirname(config.identitySecretsPath);
const identityObjectPath = path.join(secretsDir, "identity-object.json");
const accountPath = config.secretsPath;

/** Random 32-byte value kept below 2^253 so it is always a valid
 *  BLS12-381 scalar, serialized as 64 hex chars. */
function randomScalarHex(): string {
  const b = randomBytes(32);
  b[0] &= 0x1f;
  return b.toString("hex");
}

function writeSecretFile(file: string, contents: string): void {
  fs.mkdirSync(secretsDir, { recursive: true });
  fs.writeFileSync(file, contents, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

if (fs.existsSync(accountPath)) {
  console.log(
    `Testnet account file already exists at ${accountPath} — refusing to overwrite. ` +
      `Delete it manually only if you intend to abandon that account.`,
  );
  process.exit(0);
}

const secrets = JSON.parse(fs.readFileSync(config.identitySecretsPath, "utf8"));
for (const k of ["idCredSec", "prfKey", "blindingRandomness"]) {
  if (!secrets[k]) throw new Error(`identity secrets file has no ${k}`);
}
const identityVersioned = JSON.parse(fs.readFileSync(identityObjectPath, "utf8"));
const idObject = (identityVersioned.value ?? identityVersioned) as IdentityObjectV1;
if (!idObject.attributeList || !idObject.preIdentityObject) {
  throw new Error("identity object does not look like an IdentityObjectV1");
}

const client = new ConcordiumGRPCNodeClient(
  config.grpcHost,
  config.grpcPort,
  credentials.createSsl(),
);
const globalContext = await client.getCryptographicParameters();
let ipInfo: IpInfo | null = null;
for await (const ip of client.getIdentityProviders()) {
  if (Number((ip as any).ipIdentity) === 0) ipInfo = ip as IpInfo;
}
if (!ipInfo) throw new Error("Testnet identity provider 0 not found on-chain");
const arsInfos: Record<string, ArInfo> = {};
for await (const ar of client.getAnonymityRevokers()) {
  arsInfos[String((ar as any).arIdentity)] = ar as ArInfo;
}
console.log(
  `IP: ${(ipInfo as any).ipDescription?.name} (identity 0); ARs available: ${Object.keys(arsInfos).join(", ")}`,
);

// Fresh ed25519 keypair for the account. The 32-byte seed is the signKey
// the rest of the build uses (buildBasicAccountSigner takes the seed hex).
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const privJwk = privateKey.export({ format: "jwk" }) as any;
const pubJwk = publicKey.export({ format: "jwk" }) as any;
const seed = Buffer.from(privJwk.d, "base64url");
const pub = Buffer.from(pubJwk.x, "base64url");
if (seed.length !== 32 || pub.length !== 32) {
  throw new Error(`unexpected ed25519 key sizes (seed ${seed.length}, pub ${pub.length})`);
}
const signKey = seed.toString("hex");
const verifyKey = pub.toString("hex");

// Commitment randomness for every attribute key (the NoSeed flow takes
// the full record, mirroring what the seed-based flow derives).
const attributeRandomness: Record<string, string> = {};
for (const name of Object.keys(AttributesKeys).filter((k) => isNaN(Number(k)))) {
  attributeRandomness[name] = randomScalarHex();
}

const expiry = TransactionExpiry.fromDate(new Date(Date.now() + 3600_000));
const payload = createCredentialPayloadNoSeed(
  {
    ipInfo,
    globalContext,
    arsInfos,
    idObject,
    revealedAttributes: [],
    credNumber: 0,
    idCredSec: secrets.idCredSec,
    prfKey: secrets.prfKey,
    sigRetrievelRandomness: secrets.blindingRandomness,
    credentialPublicKeys: {
      keys: { 0: { schemeId: "Ed25519", verifyKey } },
      threshold: 1,
    },
    attributeRandomness: attributeRandomness as any,
  },
  expiry,
);

const credId = payload.unsignedCdi.credId;
const address = getAccountAddress(credId);
const addressString = AccountAddress.toBase58(address);
console.log(`derived account address (from credId): ${addressString}`);

const signature = await signCredentialTransaction(
  { expiry: payload.expiry, unsignedCdi: payload.unsignedCdi },
  signKey,
);
const rawPayload = serializeCredentialDeploymentPayload([signature], payload);
const hash = await client.sendCredentialDeploymentTransaction(rawPayload, expiry);
const hashHex = TransactionHash.toHexString(hash);
console.log(`credential deployment submitted: ${hashHex}`);

// Persist the account secrets as soon as the deployment is submitted:
// the address is deterministic from the credId, and losing the seed
// would strand the account if this process died while waiting.
writeSecretFile(
  accountPath,
  JSON.stringify({ accountAddress: addressString, signKey }, null, 2) + "\n",
);
console.log(`account secrets saved (mode 600): ${accountPath}`);

console.log("waiting for finalization ...");
await client.waitForTransactionFinalization(hash);
try {
  const info: any = await client.getAccountInfo(address);
  const micro = info.accountAmount?.microCcd ?? info.accountAmount;
  console.log(`ACCOUNT CREATED AND VERIFIED on-chain: ${addressString}`);
  console.log(`balance: ${String(micro)} microCCD`);
  console.log(`deployment tx: ${hashHex}`);
} catch (err: any) {
  console.error(
    `Deployment finalized but getAccountInfo failed (${err.message}). ` +
      `Inspect the block item status for tx ${hashHex} to see the outcome.`,
  );
  try {
    const status: any = await client.getBlockItemStatus(hash);
    console.error(`block item status: ${JSON.stringify(status).slice(0, 800)}`);
  } catch {
    /* status lookup is best-effort diagnostics only */
  }
  process.exit(1);
}
