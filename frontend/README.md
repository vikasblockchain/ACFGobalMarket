# ACF Trading: test console (Vite + React + viem)

```bash
./scripts/dev-up.sh       # from the repo root: chain + contracts + backend + this UI
open http://localhost:5173
./scripts/dev-down.sh
```

- **Wallets:** MetaMask (any EIP-1193 wallet). On the local chain (31337), you can also use the anvil test accounts: Trader A/B/C, and Admin = the deployer.
- **Buying and selling:** users only sign EIP-712 requests, which costs no gas. The backend executes them. The only on-chain transactions a user sends are `Approve ACF` and the testnet `+ Test ACF` mint.
- **System tab:** treasury, exposure, executor gas, contract parameters. Admin accounts also get pause, refund mode, the ACF/USD price and treasury funding.

Config (`.env`): `VITE_API_URL` (default `http://localhost:3000`) and `VITE_RPC_URL` (default `http://127.0.0.1:8545`).
For Amoy, point `VITE_RPC_URL` at an Amoy RPC and run the backend against the Amoy deployment.
