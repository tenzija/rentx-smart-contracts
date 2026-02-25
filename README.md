# RealChainX Smart Contracts

Smart contracts for a booking marketplace:
- `ServiceBookingNFT`: booking receipts as ERC-721 with lockable (ERC-5192) behavior.
- `ServiceMarketplace`: batched purchases with EIP-712 signed quotes, native/ERC20 payments, optional Permit2 path, and pull-based withdrawals.

## Stack
- Solidity `0.8.28`
- Hardhat `v3`
- `hardhat-deploy` + Rocketh extensions
- TypeScript tests (Mocha + Chai + Ethers v6)
- OpenZeppelin Contracts v5

## Repository Layout
- `contracts/` core contracts and mocks
- `test/` unit/integration tests
- `deploy/full-deployment/` deploy script(s)
- `scripts/mvp_test/` operational scripts for pending balances and withdrawals
- `deployments/sepolia/` checked-in deployment artifacts
- `generated/`, `types/` typed artifacts/ABIs

## Quick Start

### 1. Install
```bash
npm install
```

### 2. Configure environment
Create `.env` in repo root:

```bash
SEPOLIA_RPC_URL=https://...
SEPOLIA_PRIVATE_KEY=0x...
ETHERSCAN_API_KEY=...
```

Optional deploy config:

```bash
RCX_FINAL_ADMIN=0x...
RCX_ADMIN_DELAY=0
RCX_NFT_NAME="Service Booking NFT"
RCX_NFT_SYMBOL=SBK
RCX_BASE_URI=ipfs://base/
RCX_QUOTE_SIGNER=0x...
RCX_FEE_RECIPIENT=0x...
RCX_PROTOCOL_FEE_BPS=200
RCX_PERMIT2=0x000000000022D473030F116dDEE9F6B43aC78BA3
RCX_BEGIN_ADMIN_TRANSFER=0
WAIT_CONFIRMATIONS=1
```

### 3. Compile
```bash
npx hardhat compile
```

### 4. Test
```bash
npx hardhat test
```

## Deployment

Deploy full stack to Sepolia:

```bash
npx hardhat deploy --network sepolia --tags full-deployment
```

This deploy flow:
1. Deploys `ServiceBookingNFT` (or reuses existing deployment).
2. Deploys `ServiceMarketplace` (or reuses existing deployment).
3. Grants `MINTER_ROLE` on NFT to marketplace.
4. Optionally grants ops roles + begins admin transfer.

See detailed deploy docs in [deploy/README.md](/c:/Users/milos/OneDrive/Documents/GitHub/rentx-smart-contracts/deploy/README.md).

## Current Checked-In Sepolia Addresses
- `ServiceBookingNFT`: `0x5864248c525afee6afd490db9adbb016fe0ace0f`
- `ServiceMarketplace`: `0xebf5be6671dc3802d68da9b6a72251a7f40fd364`

(Source: `deployments/sepolia/*.json`)

## Contract Verification
If needed:

```bash
npx hardhat verify --network sepolia <CONTRACT_ADDRESS> <CONSTRUCTOR_ARGS...>
```

## Operational Scripts
Examples:

```bash
npx hardhat run scripts/mvp_test/native/readPendingNative.ts --network sepolia
npx hardhat run scripts/mvp_test/native/withdrawPendingNative.ts --network sepolia
npx hardhat run scripts/mvp_test/erc20/readPendingErc20.ts --network sepolia
npx hardhat run scripts/mvp_test/erc20/withdrawPendingErc20.ts --network sepolia
```

See full script usage in [scripts/README.md](/c:/Users/milos/OneDrive/Documents/GitHub/rentx-smart-contracts/scripts/README.md).

## Security Notes
- Quote authorization uses EIP-712 + `SignatureChecker` (EOA and ERC-1271).
- Replay protection: `nonceUsed[payer][nonce]`.
- Pull-withdraw pattern for provider/fee payouts.
- Reentrancy guarded on purchase and withdraw paths.
- Fee-on-transfer ERC20s are explicitly rejected.

## Additional Docs
- [contracts/README.md](/c:/Users/milos/OneDrive/Documents/GitHub/rentx-smart-contracts/contracts/README.md)
- [test/README.md](/c:/Users/milos/OneDrive/Documents/GitHub/rentx-smart-contracts/test/README.md)
- [deploy/README.md](/c:/Users/milos/OneDrive/Documents/GitHub/rentx-smart-contracts/deploy/README.md)
- [scripts/README.md](/c:/Users/milos/OneDrive/Documents/GitHub/rentx-smart-contracts/scripts/README.md)
