// CLI: recover the TESTNET identity object for the locally stored
// identity secrets, via the identity provider's recovery endpoint
// (official wallet flow: GET <recoveryStart>?state={"idRecoveryRequest":...}
// returns the identity object JSON directly).
//
// Secret values are NEVER printed. The recovered identity object is
// written mode-600 next to the other identity secrets.
import fs from "node:fs";
import path from "node:path";
import {
  createIdentityRecoveryRequestWithKeys,
  type IpInfo,
} from "@concordium/web-sdk";
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";
import { config } from "../src/config.js";

const RECOVERY_START = "https://id-service.testnet.concordium.com/api/v1/recover";
const secretsDir = path.dirname(config.identitySecretsPath);
const identityObjectPath = path.join(secretsDir, "identity-object.json");

function writeSecretFile(file: string, contents: string): void {
  fs.mkdirSync(secretsDir, { recursive: true });
  fs.writeFileSync(file, contents, { mode: 0o600 });
  fs.chmodSync(file, 0o600);
}

const secrets = JSON.parse(fs.readFileSync(config.identitySecretsPath, "utf8"));
if (!secrets.idCredSec) throw new Error("identity secrets file has no idCredSec");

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

const timestamp = Math.floor(Date.now() / 1000);
const idRecoveryRequest = createIdentityRecoveryRequestWithKeys({
  ipInfo,
  globalContext,
  timestamp,
  idCredSec: secrets.idCredSec,
});

const url =
  `${RECOVERY_START}?state=` +
  encodeURIComponent(JSON.stringify({ idRecoveryRequest }));

console.log("requesting identity recovery from the testnet IP ...");
const res = await fetch(url, { signal: AbortSignal.timeout(30_000) });
const text = await res.text();
console.log(`recovery endpoint responded: HTTP ${res.status}`);
if (!res.ok) {
  console.log(`body: ${text.slice(0, 300)}`);
  process.exit(1);
}
const parsed = JSON.parse(text);
writeSecretFile(identityObjectPath, text.endsWith("\n") ? text : text + "\n");
const top = parsed && typeof parsed === "object" ? Object.keys(parsed) : [];
console.log(`IDENTITY OBJECT RECOVERED — saved (mode 600): ${identityObjectPath}`);
console.log(`top-level keys: ${top.join(", ")}`);
