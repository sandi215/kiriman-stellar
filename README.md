# Kiriman — scheduled family remittance on Stellar

*Kiriman* (Indonesian: "the money sent home") is a Soroban vault for people
who work far from their family — truck drivers, migrant workers, sailors.

The sender locks the full amount upfront. The contract releases a fixed
tranche to the family every period, and the family claims whenever they
want. The sender can cancel at any time and gets back only what hasn't been
released yet — money already released belongs to the family, no matter what.

Built for **Stellar Hacks: Full Orbit** (DoraHacks), December 2026.

## The problem

Millions of workers send money home on a rhythm: every week, every payday.
But the rhythm depends on the sender — remembering, having signal, having a
working phone, being near a place to send from. A truck driver on a
multi-day route or a sailor at sea can't always send on schedule, and the
family at home still needs this week's money for food, school, and rent.

Kiriman removes the sender from the loop after day one. Fund the whole
schedule once — say 100 XLM every week for 4 weeks — and each tranche
becomes claimable automatically. The family never waits on a phone signal
again.

## Try it (testnet demo, no wallet extension)

Open the demo page: **https://sandi215.github.io/kiriman-stellar/**
(GitHub Pages, `docs/` in this repo). It creates two
testnet wallets in your browser — sender and family — funds them from
Friendbot, and lets you create a schedule, watch tranches release, claim as
the family, and cancel as the sender. Testnet XLM has no value; keys never
leave your device.

**Live contract (Stellar testnet):**
`CB5P3PG7P6BY4YRNKBDWLBJGIEVNPUHOPG5ZQEOSMXM65VZRKZO6KOZ5`
([explorer](https://stellar.expert/explorer/testnet/contract/CB5P3PG7P6BY4YRNKBDWLBJGIEVNPUHOPG5ZQEOSMXM65VZRKZO6KOZ5))

End-to-end demo transactions (deploy → create schedule → claim → cancel
with refund), all on testnet, 11 Dec 2026:

- [`b4fc6f15…`](https://stellar.expert/explorer/testnet/tx/b4fc6f152d5f20ed6fecbb1473553252ddb08ead8fe9f7332fde7b3408066599)
- [`be537c97…`](https://stellar.expert/explorer/testnet/tx/be537c97e2824ea6b2c6561f52c9b3771df881644cc400e404af4742fae3f2a8)
- [`60eb262f…`](https://stellar.expert/explorer/testnet/tx/60eb262f62f55d01a23ee5a218863ac18cb351e3903fccc621727dd950ff22dd)

Demo result: schedule of 1 XLM × 4 created → 1 XLM claimable immediately →
recipient claimed 1 XLM → sender cancelled and was refunded the 3 XLM not
yet released.

## How it works

| Function | Who | What |
| --- | --- | --- |
| `create(sender, recipient, token, amount_per_period, period_secs, periods, start_time)` | sender | Funds the whole schedule upfront (any SEP-41 token — XLM, USDC, …). `start_time = 0` means now. Returns the schedule id. |
| `claimable(id)` | anyone | How much the recipient can take right now. |
| `claim(id)` | recipient | Withdraws all released tranches at once. |
| `cancel(id)` | sender | Stops the schedule. Unreleased tranches refund; released-but-unclaimed tranches stay claimable forever. |
| `get_schedule(id)` / `next_id()` | anyone | Read schedule state / count. |

Design choices that matter for remittance:

- **Fully funded upfront** — the family never depends on the sender's
  future balance, memory, or connectivity.
- **Released = family's, forever** — cancelling can never claw back a
  tranche whose release time has passed, even if unclaimed. No rug, no
  family dispute.
- **Claim anytime, in bulk** — the family doesn't need to be online at the
  release moment; tranches accumulate.
- **Any SEP-41 token** — XLM for the demo, USDC for real remittance.
- Events (`created` / `claimed` / `cancelled`) and storage TTL extension so
  schedules survive long horizons.

## Architecture

```
contracts/kiriman/   Soroban contract (Rust, soroban-sdk 30) + 5 unit tests
docs/                One-page demo frontend (static HTML/JS, stellar-sdk v17
                     via CDN, GitHub Pages-ready) — demo wallets in
                     localStorage, Friendbot-funded, talks straight to
                     Soroban RPC testnet
scripts/deploy.mjs   Testnet deploy + live end-to-end demo (Node, stellar-sdk)
```

The frontend is deliberately build-free: one HTML file, one JS module, the
official `@stellar/stellar-sdk` v17 from CDN. (v13 cannot parse protocol-30
XDR; v17 is required.)

## Run it yourself

Prerequisites: Rust (stable ≥ 1.91) with the `wasm32v1-none` target, Node 18+.

```bash
git clone https://github.com/sandi215/kiriman-stellar && cd kiriman-stellar

# Contract: unit tests + wasm build
export PATH="$HOME/.cargo/bin:$PATH" RUSTUP_TOOLCHAIN=stable
rustup target add wasm32v1-none
cargo test                                   # 5/5 tests
cargo build --release --target wasm32v1-none # contract wasm (~7.4 KB)

# Deploy a fresh copy to testnet + run the live demo
cd scripts && npm install && node deploy.mjs

# Frontend: any static server works
cd ../docs && python3 -m http.server 8000    # open http://localhost:8000
```

`scripts/deploy.mjs` creates a fresh testnet keypair, funds it via
Friendbot, uploads the wasm, deploys the contract, then runs
create → claimable → claim → cancel against it and prints every tx hash.

## What was built during the hackathon

Everything in this repo: the Soroban contract and its test suite, the
testnet deployment and live demo, and the one-page frontend. Started
11 Dec 2026 for Stellar Hacks: Full Orbit; git history shows the build.

## Roadmap

- USDC schedules + fiat off-ramp guidance for the family side
- "Top up" an existing schedule instead of creating a new one
- Optional claim notifications (the family gets pinged when a tranche lands)
- Mainnet deployment with a security review
