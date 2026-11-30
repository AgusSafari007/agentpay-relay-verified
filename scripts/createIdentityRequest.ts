// CLI: programmatic TESTNET identity issuance attempt (official path).
//
// What this does:
//   1. Reads the chain's identity-provider / anonymity-revoker info and
//      cryptographic parameters over gRPC (public data).
//   2. Generates the identity secrets LOCALLY (idCredSec, prfKey,
//      blinding randomness) and stores them mode-600 outside the repo.
//      Secret values are NEVER printed.
//   3. Builds a V1 identity request with @concordium/web-sdk
//      (createIdentityRequestWithKeys) and saves it next to the secrets.
//   4. Attempts the identity provider's HTTP issuance flow
//      (GET /api/v1/identity -> redirect with code -> GET
//      /api/v1/identity/token) against the Concordium testnet IP.
//      If the issuer endpoint is unreachable, the script stops at that
//      exact point and reports it — the saved request + secrets remain
//      valid for the wallet-based flow documented in STATUS.md.
//
// The testnet IP (identity 0, "Concordium testnet IP") issues testnet
// identities without real documents; this is the documented developer
// path, not an unofficial shortcut.
import fs from "node:fs";
import path from "node:path";
import { randomBytes } from "node:crypto";
import {
  createIdentityRequestWithKeys,
  type ArInfo,
  type IpInfo,
} from "@concordium/web-sdk";
import { ConcordiumGRPCNodeClient, credentials } from "@concordium/web-sdk/nodejs";
import { config } from "../src/config.js";

const ISSUER_BASE = "https://identity-issuer.testnet.concordium.com";
const REDIRECT_URI = "https://example.com/concordium-callback";
const secretsDir = path.dirname(config.identitySecretsPath);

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

if (fs.existsSync(config.identitySecretsPath)) {
  console.log(
    `Identity secrets already exist at ${config.identitySecretsPath} — refusing to overwrite. ` +
      `Delete them manually only if you intend to abandon that identity.`,
  );
  process.exit(0);
}

const idCredSec = randomScalarHex();
const prfKey = randomScalarHex();
const blindingRandomness = randomScalarHex();

const request = createIdentityRequestWithKeys({
  ipInfo,
  globalContext,
  arsInfos,
  arThreshold: 1,
  prfKey,
  idCredSec,
  blindingRandomness,
});

writeSecretFile(
  config.identitySecretsPath,
  JSON.stringify(
    {
      network: "testnet",
      ipIdentity: 0,
      idCredSec,
      prfKey,
      blindingRandomness,
      createdAt: new Date().toISOString(),
      note: "Generated locally by scripts/createIdentityRequest.ts. Never share or commit.",
    },
    null,
    2,
  ) + "\n",
);
writeSecretFile(config.identityRequestPath, JSON.stringify(request, null, 2) + "\n");
console.log(`identity secrets saved (mode 600): ${config.identitySecretsPath}`);
console.log(`identity request saved: ${config.identityRequestPath}`);

const issuanceUrl =
  `${ISSUER_BASE}/api/v1/identity?state=agentpay-verified` +
  `&response_type=code&redirect_uri=${encodeURIComponent(REDIRECT_URI)}` +
  `&scope=identity&request_object=${encodeURIComponent(JSON.stringify(request))}`;
writeSecretFile(path.join(secretsDir, "issuance-url.txt"), issuanceUrl + "\n");
console.log(`issuance URL saved: ${path.join(secretsDir, "issuance-url.txt")}`);

console.log("attempting issuer flow over HTTPS (30s timeout) ...");
try {
  const res = await fetch(issuanceUrl, {
    redirect: "manual",
    signal: AbortSignal.timeout(30_000),
  });
  console.log(`issuer responded: HTTP ${res.status}`);
  const location = res.headers.get("location");
  if (res.status >= 300 && res.status < 400 && location) {
    const code = new URL(location).searchParams.get("code");
    if (!code) throw new Error(`Redirect carried no code: ${location.slice(0, 120)}`);
    const tokenUrl =
      `${ISSUER_BASE}/api/v1/identity/token?code=${encodeURIComponent(code)}` +
      `&grant_type=authorization_code&redirect_uri=${encodeURIComponent(REDIRECT_URI)}`;
    const tokenRes = await fetch(tokenUrl, { signal: AbortSignal.timeout(30_000) });
    const tokenText = await tokenRes.text();
    if (!tokenRes.ok) throw new Error(`token exchange HTTP ${tokenRes.status}: ${tokenText.slice(0, 200)}`);
    writeSecretFile(
      path.join(secretsDir, "identity-object.json"),
      tokenText.endsWith("\n") ? tokenText : tokenText + "\n",
    );
    console.log(`IDENTITY ISSUED — identity object saved (mode 600): ${path.join(secretsDir, "identity-object.json")}`);
  } else {
    const body = (await res.text()).slice(0, 300);
    console.log(`issuer did not redirect (body: ${body || "empty"}) — issuance not completed by this run.`);
  }
} catch (err: any) {
  console.log(`ISSUER UNREACHABLE from this machine: ${err.message}`);
  console.log(
    "The identity request + secrets are saved and remain valid. Remaining manual step: " +
      "open the saved issuance URL in a normal browser, or request the identity from the " +
      "Concordium Wallet for Web (Testnet -> Concordium testnet IP). See STATUS.md.",
  );
}
