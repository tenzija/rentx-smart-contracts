//// npx hardhat run scripts/mvp_test/erc20/withdrawPendingErc20.ts --network sepolia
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

function isZeroAddress(a: string) {
  return a.toLowerCase() === "0x0000000000000000000000000000000000000000";
}

async function tryTokenMeta(ethers: any, tokenAddr: string) {
  const ERC20_META_ABI = [
    "function symbol() view returns (string)",
    "function decimals() view returns (uint8)",
    "function name() view returns (string)",
  ] as const;

  const t = new ethers.Contract(tokenAddr, ERC20_META_ABI, ethers.provider);

  let symbol = "ERC20";
  let decimals = 18;
  let name = "Token";

  try { symbol = (await t.symbol()) as string; } catch {}
  try { decimals = Number(await t.decimals()); } catch {}
  try { name = (await t.name()) as string; } catch {}

  return { symbol, decimals, name };
}

function fmtUnits(ethers: any, value: bigint, decimals: number, symbol: string) {
  try {
    return `${ethers.formatUnits(value, decimals)} ${symbol} (${value.toString()} base)`;
  } catch {
    return `${value.toString()} base (${symbol})`;
  }
}

async function main() {
  const { ethers } = await hre.network.connect();

  // Required
  const MARKETPLACE = mustEnv("MARKETPLACE");
  const TOKEN = mustEnv("TOKEN"); // ERC20 token address (NOT zero)

  // Optional: withdraw using a specific wallet (recommended for provider withdraw)
  const WITHDRAWER_PRIVATE_KEY = optEnv("WITHDRAWER_PRIVATE_KEY");

  // Optional: just for printing (you can set PROVIDER to compare pending values)
  const PROVIDER = optEnv("PROVIDER");

  if (isZeroAddress(TOKEN)) {
    throw new Error("TOKEN is zero-address. This script is for ERC20 withdrawals. Use a real ERC20 token address.");
  }

  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function withdraw(address token)",
  ] as const;

  const ERC20_BAL_ABI = [
    "function balanceOf(address owner) view returns (uint256)",
  ] as const;

  // Signer selection:
  // - If WITHDRAWER_PRIVATE_KEY is set, we withdraw as that wallet (best for provider).
  // - Else we use the network's default first signer (from hardhat config accounts).
  let signer: any;
  if (WITHDRAWER_PRIVATE_KEY) {
    signer = new ethers.Wallet(WITHDRAWER_PRIVATE_KEY, ethers.provider);
  } else {
    const signers = await ethers.getSigners();
    if (signers.length === 0) throw new Error("No signers available. Provide WITHDRAWER_PRIVATE_KEY.");
    signer = signers[0];
  }

  const caller = await signer.getAddress();

  const mp = new ethers.Contract(MARKETPLACE, MARKETPLACE_ABI, signer);
  const token = new ethers.Contract(TOKEN, ERC20_BAL_ABI, ethers.provider);

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);
  console.log("Token:", TOKEN);
  console.log("Withdraw caller (msg.sender):", caller);

  // Token meta for nicer formatting
  const meta = await tryTokenMeta(ethers, TOKEN);
  console.log("Token meta:", meta);

  // Read pending for caller (this is the amount withdraw() will pay)
  const pendingBefore = (await mp.pending(caller, TOKEN)) as bigint;
  console.log("Pending BEFORE (caller):", fmtUnits(ethers, pendingBefore, meta.decimals, meta.symbol));

  // Optional: compare a specific provider address
  if (PROVIDER) {
    const p = (await mp.pending(PROVIDER, TOKEN)) as bigint;
    console.log("Pending BEFORE (PROVIDER env):", PROVIDER, "=>", fmtUnits(ethers, p, meta.decimals, meta.symbol));
    if (PROVIDER.toLowerCase() !== caller.toLowerCase()) {
      console.log("NOTE: withdraw() pays msg.sender only. To withdraw PROVIDER pending, run with that wallet as caller.");
    }
  }

  // Balance before
  const balBefore = (await token.balanceOf(caller)) as bigint;
  console.log("Caller token balance BEFORE:", fmtUnits(ethers, balBefore, meta.decimals, meta.symbol));

  // Execute withdraw (will revert if pending == 0)
  console.log("Calling withdraw(token) ...");
  const tx = await mp.withdraw(TOKEN);
  console.log("Tx sent:", tx.hash);

  const receipt = await tx.wait();
  console.log("Mined in block:", receipt.blockNumber);

  // After
  const pendingAfter = (await mp.pending(caller, TOKEN)) as bigint;
  const balAfter = (await token.balanceOf(caller)) as bigint;

  console.log("Pending AFTER (caller):", fmtUnits(ethers, pendingAfter, meta.decimals, meta.symbol));
  console.log("Caller token balance AFTER:", fmtUnits(ethers, balAfter, meta.decimals, meta.symbol));

  const delta = balAfter - balBefore;
  console.log("Token delta:", fmtUnits(ethers, delta, meta.decimals, meta.symbol));

  // Simple sanity
  if (pendingBefore > 0n && pendingAfter !== 0n) {
    console.log("WARNING: pendingAfter is not 0. Check revert / token address / caller wallet.");
  }
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
