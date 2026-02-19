//// npx hardhat run scripts/mvp_test/erc20/withdrawPendingErc20.ts --network sepolia
import hre from "hardhat";

function mustEnv(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

function fmtUnits(ethers: any, value: bigint, decimals: number): string {
  try {
    return `${ethers.formatUnits(value, decimals)} (raw ${value.toString()})`;
  } catch {
    return value.toString();
  }
}

async function main() {
  // Hardhat v3: get ethers from the connected network object
  const { ethers } = await hre.network.connect();

  // Required
  const MARKETPLACE = mustEnv("MARKETPLACE");
  const PROVIDER = mustEnv("PROVIDER"); // provider address to withdraw for (must be msg.sender)
  const TOKEN = mustEnv("TOKEN");       // ERC20 token address used for payment (e.g. USDC-like)

  // Minimal ABIs we need
  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function withdraw(address token)",
  ] as const;

  const ERC20_ABI = [
    "function balanceOf(address) view returns (uint256)",
    "function decimals() view returns (uint8)",
    "function symbol() view returns (string)",
  ] as const;

  // The signer used is the network account (from SEPOLIA_PRIVATE_KEY in your hardhat.config.ts)
  const [signer] = await ethers.getSigners();
  const signerAddr = await signer.getAddress();

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);
  console.log("Token:", TOKEN);
  console.log("Signer (msg.sender):", signerAddr);
  console.log("Provider (withdraw target):", PROVIDER);

  if (signerAddr.toLowerCase() !== PROVIDER.toLowerCase()) {
    throw new Error(
      [
        "Signer address must match PROVIDER for withdraw() to pay out to the provider.",
        `Signer:   ${signerAddr}`,
        `PROVIDER: ${PROVIDER}`,
        "",
        "Fix: set SEPOLIA_PRIVATE_KEY to the provider wallet private key, or set PROVIDER to the signer address.",
      ].join("\n"),
    );
  }

  const mp = new ethers.Contract(MARKETPLACE, MARKETPLACE_ABI, signer);
  const token = new ethers.Contract(TOKEN, ERC20_ABI, signer);

  // Token meta (best-effort)
  let decimals = 18;
  let symbol = "TOKEN";
  try {
    decimals = Number((await token.decimals()) as bigint);
  } catch {}
  try {
    symbol = (await token.symbol()) as string;
  } catch {}

  console.log("Token meta:", { symbol, decimals });

  // Before state
  const pendingBefore = (await mp.pending(PROVIDER, TOKEN)) as bigint;
  const providerTokenBefore = (await token.balanceOf(PROVIDER)) as bigint;
  const contractTokenBefore = (await token.balanceOf(MARKETPLACE)) as bigint;

  const providerEthBefore = (await ethers.provider.getBalance(PROVIDER)) as bigint; // for gas delta

  console.log(`Pending before (${symbol}):`, fmtUnits(ethers, pendingBefore, decimals));
  console.log(`Provider token balance before (${symbol}):`, fmtUnits(ethers, providerTokenBefore, decimals));
  console.log(`Contract token balance before (${symbol}):`, fmtUnits(ethers, contractTokenBefore, decimals));
  console.log("Provider ETH balance before:", ethers.formatEther(providerEthBefore), "ETH");

  if (pendingBefore === 0n) {
    console.log("Nothing to withdraw for provider (pending=0). Exiting.");
    return;
  }

  // Withdraw ERC20
  console.log(`Sending withdraw(${symbol})...`);
  const tx = await mp.withdraw(TOKEN);
  console.log("Tx hash:", tx.hash);

  const receipt = await tx.wait();
  if (!receipt) throw new Error("No receipt returned");

  const gasUsed = receipt.gasUsed as bigint;
  const effGasPrice = (receipt.effectiveGasPrice ?? 0n) as bigint;
  const gasCost = gasUsed * effGasPrice;

  console.log("Mined in block:", receipt.blockNumber);
  console.log("Gas used:", gasUsed.toString());
  console.log("Effective gas price:", effGasPrice.toString(), "wei");
  console.log("Estimated gas cost:", `${ethers.formatEther(gasCost)} ETH (${gasCost.toString()} wei)`);

  // After state
  const pendingAfter = (await mp.pending(PROVIDER, TOKEN)) as bigint;
  const providerTokenAfter = (await token.balanceOf(PROVIDER)) as bigint;
  const contractTokenAfter = (await token.balanceOf(MARKETPLACE)) as bigint;

  const providerEthAfter = (await ethers.provider.getBalance(PROVIDER)) as bigint;

  console.log(`Pending after (${symbol}):`, fmtUnits(ethers, pendingAfter, decimals));
  console.log(`Provider token balance after (${symbol}):`, fmtUnits(ethers, providerTokenAfter, decimals));
  console.log(`Contract token balance after (${symbol}):`, fmtUnits(ethers, contractTokenAfter, decimals));
  console.log("Provider ETH balance after:", ethers.formatEther(providerEthAfter), "ETH");

  const providerTokenDelta = providerTokenAfter - providerTokenBefore;
  const contractTokenDelta = contractTokenAfter - contractTokenBefore;
  const providerEthDelta = providerEthAfter - providerEthBefore;

  console.log(`Provider Δ token balance (${symbol}):`, fmtUnits(ethers, providerTokenDelta, decimals));
  console.log(`Contract Δ token balance (${symbol}):`, fmtUnits(ethers, contractTokenDelta, decimals));
  console.log("Provider Δ ETH balance:", ethers.formatEther(providerEthDelta), "ETH");

  console.log(
    [
      "",
      "Expected outcomes:",
      "- pendingAfter == 0",
      `- provider token balance increases by exactly pendingBefore (${symbol})`,
      `- contract token balance decreases by exactly pendingBefore (${symbol})`,
      "- provider ETH balance decreases by ~gasCost (gas paid in ETH)",
    ].join("\n"),
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
