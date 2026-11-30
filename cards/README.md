# Agent Cards

`npm run register` writes one canonical Agent Card per agent here:

- `safari-research-agent.json` (Payer)
- `safari-datavendor-agent.json` (Payee)

The exact bytes of each file are SHA-256-pinned on-chain in the CIS-8004
registry (`metadata_hash`). Host these files unchanged at the public base
URL configured in `AGENT_CARD_BASE_URL` (default: this repo's `cards/`
folder on GitHub, `main` branch) so `verify_agent_card` and the badge
gate can fetch and match them. Never reformat a card after registration
without re-pinning it via `build_set_agent_uri`.
