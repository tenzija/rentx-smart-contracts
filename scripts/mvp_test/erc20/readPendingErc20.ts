//// npx hardhat run scripts/mvp_test/erc20/readPendingErc20.ts --network sepolia
import hre from "hardhat";

function mustEnv(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

function optEnv(name: string): string | undefined {
  const v = (process.env[name] ?? "").trim();
  return v ? v : undefined;
}

function fmtUnits(ethers: any, amount: bigint, decimals: number, symbol?: string): string {
  const s = symbol ? ` ${symbol}` : "";
  return `${ethers.formatUnits(amount, decimals)}${s} (${amount.toString()} raw)`;
}

async function safeCall<T>(fn: () => Promise<T>, fallback: T): Promise<T> {
  try {
    return await fn();
  } catch {
    return fallback;
  }
}

async function main() {
  // Hardhat v3: get ethers from the connected network object
  const { ethers } = await hre.network.connect();

  // Required
  const MARKETPLACE = mustEnv("MARKETPLACE");
  const TOKEN = mustEnv("TOKEN"); // ERC20 address (e.g., USDC on Sepolia)

  // Optional
  const PROVIDER = optEnv("PROVIDER");
  const FEE_RECIPIENT = optEnv("FEE_RECIPIENT");
  const PAYER = optEnv("PAYER");
  const NONCE = optEnv("NONCE");

  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function nonceUsed(address payer, uint256 nonce) view returns (bool)",
  ] as const;

  const ERC20_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
    "function name() view returns (string)",
  ] as const;

  const mp = new ethers.Contract(MARKETPLACE, MARKETPLACE_ABI, ethers.provider);
  const erc20 = new ethers.Contract(TOKEN, ERC20_ABI, ethers.provider);

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);
  console.log("Token:", TOKEN);

  // Token metadata (best-effort)
  const decimals = await safeCall(async () => Number(await erc20.decimals()), 18);
  const symbol = await safeCall(async () => (await erc20.symbol()) as string, undefined);
  const name = await safeCall(async () => (await erc20.name()) as string, undefined);

  console.log("Token meta:", {
    name: name ?? "(unknown)",
    symbol: symbol ?? "(unknown)",
    decimals,
  });

  // Marketplace token balance
  const contractTokenBal = (await erc20.balanceOf(MARKETPLACE)) as bigint;
  console.log("Contract balance (ERC20):", fmtUnits(ethers, contractTokenBal, decimals, symbol));

  // Pending balances (ERC20)
  if (PROVIDER) {
    const p = (await mp.pending(PROVIDER, TOKEN)) as bigint;
    console.log("Pending provider (ERC20):", PROVIDER, "=>", fmtUnits(ethers, p, decimals, symbol));
  } else {
    console.log("Pending provider (ERC20): (skipped) set PROVIDER");
  }

  if (FEE_RECIPIENT) {
    const f = (await mp.pending(FEE_RECIPIENT, TOKEN)) as bigint;
    console.log("Pending feeRecipient (ERC20):", FEE_RECIPIENT, "=>", fmtUnits(ethers, f, decimals, symbol));
  } else {
    console.log("Pending feeRecipient (ERC20): (skipped) set FEE_RECIPIENT");
  }

  // Optional sanity: nonceUsed
  if (PAYER && NONCE) {
    const nonce = BigInt(NONCE);
    const used = (await mp.nonceUsed(PAYER, nonce)) as boolean;
    console.log(`nonceUsed(${PAYER}, ${nonce.toString()}):`, used);
  } else {
    console.log("nonceUsed: (optional) set PAYER and NONCE");
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
