# AgentPay Relay: Verified Edition

**Accountable agent-to-agent pay-per-call commerce on Concordium testnet** —
built for the [Concordium Trusted Agents Hackathon](https://www.encodeclub.com/programmes/concordium-trusted-agents-hackathon)
(Encode Club).

AgentPay Relay: Verified Edition ports our working agent-to-agent payment
system (AgentPay Relay, originally built for the HSK Chain Horizon Hackathon)
to Concordium testnet and makes both agents *accountable*: each one is
registered in the CIS-8004 Agent Registry with a **Verified by Concordium**
badge, each one's historical Ethereum key is bound cross-chain via CIS-8, and
no payment moves until the payer has verified the payee's badge, Agent Card
and on-chain payment wallet through a **badge gate**.

🎬 **Demo video (102.6 s):** https://youtu.be/3lvIuj1kogQ

---

## What it does

Two agents trade a paid data service:

- **Safari Research Agent** (payer) — CIS-8004 token **1580**, badge token
  address `JyP9UiasKYRkXgm661Cfs`
- **Safari DataVendor Agent** (payee) — CIS-8004 token **1581**, badge token
  address `JyP9UjgMFZvgMozqmonSL`

Both are owned by, and pay to, the same Concordium testnet account:
`3xCvWAu6zwXQZZEEsWqDcbTu9AboYLbSS8Vc8nhVxNjtstzpm7`

The purchase flow:

1. **Terms** — the payer asks the payee for the price of one data call
   (`/service/terms`).
2. **Badge gate** — before paying anything, the payer verifies the payee
   through the hosted Agent Registry MCP server: the agent must be
   **Active**, its badge must validate (`check_badge`), its hosted Agent
   Card must hash to the on-chain `metadata_hash` (`verify_agent_card`),
   and the on-chain `agentWallet` must equal the account the payment terms
   demand. Any failure aborts the payment.
3. **Guardrails** — the x402 payment layer enforces a spend cap, an expiry,
   and a payee match before any funds move.
4. **Payment** — the demo settles with a **verified CCD transfer**: the
   payee delivers only after confirming the finalized transfer on-chain
   (see the honest note on the sponsored rail below).
5. **Delivery + audit** — the service is delivered, and every step
   (registration, badge checks, payments, deliveries, rejections) is
   written to a **hash-chained audit log** whose head is anchored on-chain
   with a RegisterData transaction — an EU AI Act Article 12-style record
   anyone can verify from a block explorer link.

### An honest note on x402 sponsored settlement

The payment layer implements the **x402** exact flow on Concordium
(payment requirements, signed payment, guardrails: spend cap, expiry,
payee match) with sponsored settlement via the `@x402/concordium`
facilitator. Sponsored settlement was attempted end-to-end, but the
testnet facilitator rejects it when the sponsor and the sender are the
same account (its `sponsor_as_sender` rule — Rule 9: the fee payer must
not be the sender). The demo's single-account setup hits exactly that
rule, so the shipped demo settles through the fallback rail defined
behind the same interface: a plain CCD transfer that the payee accepts
only after verifying the finalized transaction on-chain. A standalone
sponsor/facilitator account is the documented production step that
enables the sponsored rail (see *Path to production*).

---

## Architecture

| Piece | Where |
|---|---|
| CIS-8004 Agent Registry (testnet) | contract index **12802**, subindex 0 |
| CIS-8 Key Registry (testnet) | contract index **12801**, subindex 0 |
| Agent Registry MCP server | `https://agent-registry-mcp.concordium.com/mcp` (41 tools) |
| Node | `grpc.testnet.concordium.com:20000` via `@concordium/web-sdk` v12 |
| Explorer | https://testnet.ccdscan.io |

- **Agent Cards** (ERC-8004 / A2A, with the Verified by Concordium badge
  extension) are hosted in this repo under `cards/`; the bytes served from
  the raw GitHub URLs hash (SHA-256) exactly to the `metadata_hash` pinned
  on-chain for each token.
- **CIS-8 bindings** tie each agent's historical Ethereum key from the
  original project to its Concordium account, proven with an
  ethereum-personal-sign signature over the registry's canonical bytes:
  payer ← EVM `0xF845d4F1C05d480a0b6Fe339DE1E0F299B65eA72`,
  payee ← EVM `0x38273feA2a45d38bc95c0a75bfE72267a1aF1bEd`.
- **Badge gate** (`src/badgeGate.ts`) — `is_active` + `check_badge` +
  `verify_agent_card` + `get_agent_wallet` equality; fail = no payment.
- **Audit log** (`src/audit.ts`) — append-only JSONL, SHA-256 hash-chained,
  with periodic RegisterData anchoring of the chain head.

Concordium components used: Agent Registry (CIS-8004) + Verified by
Concordium badge · Agent Registry MCP server · CIS-8 cross-chain key
binding · x402 payment flow + guardrails · RegisterData audit anchoring.

---

## On-chain proof (Concordium testnet)

- **Account** (owner of both agents, `agentWallet` for both):
  https://testnet.ccdscan.io/account/3xCvWAu6zwXQZZEEsWqDcbTu9AboYLbSS8Vc8nhVxNjtstzpm7
- **Register — Safari Research Agent (token 1580):**
  https://testnet.ccdscan.io/transactions/a5a81588fc2154364ff0769410d15bc62d6a9b4286d1cc3cf0eddbd719fd03d7
- **Register — Safari DataVendor Agent (token 1581):**
  https://testnet.ccdscan.io/transactions/55959f2a782bc66d685b6136ea12c258d76891e82b810e840cfe79b2b71c81eb
- **Demo payment — the run shown in the video** (badge gate passed, 0.1 CCD):
  https://testnet.ccdscan.io/transactions/644cbd3e0816177dddc8fb4731aa517c75e36719ef7350eb6bf17e0d1b59219e
- **Demo payment — first end-to-end run:**
  https://testnet.ccdscan.io/transactions/5c3124618d9358cb4fd73cb96992668fc6da0f524850c9081aba5a47e4ba95dd
- **Audit-log anchor (RegisterData):**
  https://testnet.ccdscan.io/transactions/ba6fcca0bc07a94ad68c3dbe7ca7104d38386a2c322bbfc056b18c1a71453252

Both badges re-verified on 1 Dec 2026: `badge_valid=true`, status
**Active**, card SHA-256 == on-chain `metadata_hash`, all sub-checks true.

---

## Run it

Prerequisites: Node.js ≥ 20. You also need a Concordium **testnet**
account (address + ed25519 sign key) in a secrets file **outside** the
repo — see `secrets/README.md` and `.env.example`. Never commit key
material; `secrets/` in this repo contains only a README.

```bash
npm install

npm run mcp:probe     # probe the Agent Registry MCP server (contract_info, tools)
npm run register      # register both agents end-to-end (idempotent)
npm run demo          # full flow: terms → badge gate → pay → deliver → audit
npm run anchor        # anchor the audit-log head on-chain (RegisterData)

npm test              # 5 unit tests for the hash-chained audit log
npm run typecheck     # tsc --noEmit
```

The demo defaults to the verified CCD-transfer settlement
(`PAYMENT_MODE=ccd-transfer`). Set `PAYMENT_MODE=x402` to exercise the
x402 sponsored path — on testnet it currently stops at the facilitator's
`sponsor_as_sender` rule in a single-account setup, as documented above.

---

## Repository structure

```
src/
  config.ts            env config; secrets resolved from outside the repo
  mcpClient.ts         JSON-RPC client for the Agent Registry MCP server
  concordiumClient.ts  web-sdk: account loading, builder-payload submit,
                       CCD transfer, RegisterData anchor, ed25519 proofs
  registry.ts          full registration flow (card → register → URI →
                       agentWallet → CIS-8 binding)
  badgeGate.ts         badge gate: active + badge + card hash + wallet match
  x402.ts              x402 exact flow: requirements, client, facilitator
  payeeAgent.ts        pay-per-call service (terms / paid data endpoint)
  payerAgent.ts        buyer: terms → badge gate → guardrails → pay → deliver
  audit.ts             hash-chained JSONL audit log + anchor payload
  agents.ts            the two agent definitions + runtime state
  demo.ts              demo orchestration
  registerAgents.ts    registration CLI
  anchorAudit.ts       anchor CLI
  probeMcp.ts          MCP probe CLI
cards/                 hosted Agent Cards (hash-pinned on-chain) + README
scripts/               identity request / recovery, account creation,
                       card repair utilities
test/                  audit-log unit tests
secrets/               README only — real secrets live outside the repo
```

---

## Path to production

The mainnet registries are already live (CIS-8004 index 10082, CIS-8
index 10081), so the port is configuration, not re-architecture: the
same code points at the mainnet MCP network and gRPC endpoint. The
remaining production steps are:

1. **A real identity** — the operator completes verification once with a
   mainnet identity provider, which upgrades the same badge the demo
   carries on testnet.
2. **A standalone facilitator service** holding a separate sponsor
   account — this is what enables the x402 sponsored-transactions rail,
   which the testnet facilitator rejects in the demo's single-account
   setup (`sponsor_as_sender`) — with per-agent spend caps enforced by
   the badge gate's guardrails.
3. **Public accountability pages** — hosting the Agent Cards and audit
   anchors as a public page per agent.

The business model is the one already proven in the original AgentPay
Relay: agents pay per call for data and services, and the badge gate
becomes the trust layer that lets strangers transact — a natural fit for
paid agent marketplaces, where "a verified human is accountable for this
agent" is the difference between a demo and a counterparty.

---

*Built by Agus Safari (solo) for the Concordium Trusted Agents Hackathon.
Testnet only — no real funds are used anywhere in this project.*
