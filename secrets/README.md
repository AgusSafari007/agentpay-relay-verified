# Secrets — DO NOT put real secrets in this folder

This directory sits inside the (public) build repo and must stay empty of
key material. All secrets live outside the repo, mode 600, under:

    ~/workspace/hackathons/concordium/secrets/

- `testnet-account.json` — `{ "accountAddress": "<base58>", "signKey": "<ed25519 seed hex>" }`
  for the Concordium testnet account (created by the wallet setup step in
  STATUS.md). Override the location with `CCD_SECRETS_PATH`.
- `identity-secrets.json`, `identity-request.json`, `identity-object.json` —
  produced by `npm run identity:request` (programmatic testnet identity
  attempt); secret values are never printed or committed.
- `payee-evm.json` — the payee agent's dedicated throwaway EVM key, used
  only for its CIS-8 binding proof. Holds no funds.

Never commit, paste, or print any of these values.
