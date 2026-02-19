//// npx hardhat run scripts/mvp_test/native/withdrawPendingNative.ts --network sepolia
import hre from "hardhat";

function mustEnv(name: string): string {
  const v = (process.env[name] ?? "").trim();
  if (!v) throw new Error(`Missing env var ${name}`);
  return v;
}

function fmtEth(ethers: any, wei: bigint): string {
  return `${ethers.formatEther(wei)} ETH (${wei.toString()} wei)`;
}

async function main() {
  // Hardhat v3: get ethers from the connected network object
  const { ethers } = await hre.network.connect();

  // Required
  const MARKETPLACE = mustEnv("MARKETPLACE");
  const PROVIDER = mustEnv("PROVIDER"); // provider address to withdraw for (must be msg.sender)

  // Minimal ABI we need
  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function withdraw(address token)",
  ] as const;

  const zero = ethers.ZeroAddress;

  // The signer used is the network account (from SEPOLIA_PRIVATE_KEY in your hardhat.config.ts)
  const [signer] = await ethers.getSigners();
  const signerAddr = await signer.getAddress();

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);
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

  // Before state
  const pendingBefore = (await mp.pending(PROVIDER, zero)) as bigint;
  const providerBalBefore = (await ethers.provider.getBalance(PROVIDER)) as bigint;
  const contractBalBefore = (await ethers.provider.getBalance(MARKETPLACE)) as bigint;

  console.log("Pending before (native):", fmtEth(ethers, pendingBefore));
  console.log("Provider balance before:", fmtEth(ethers, providerBalBefore));
  console.log("Contract balance before:", fmtEth(ethers, contractBalBefore));

  if (pendingBefore === 0n) {
    console.log("Nothing to withdraw for provider (pending=0). Exiting.");
    return;
  }

  // Withdraw
  console.log("Sending withdraw(native)...");
  const tx = await mp.withdraw(zero);
  console.log("Tx hash:", tx.hash);

  const receipt = await tx.wait();
  if (!receipt) throw new Error("No receipt returned");

  const gasUsed = receipt.gasUsed as bigint;
  const effGasPrice = (receipt.effectiveGasPrice ?? 0n) as bigint;
  const gasCost = gasUsed * effGasPrice;

  console.log("Mined in block:", receipt.blockNumber);
  console.log("Gas used:", gasUsed.toString());
  console.log("Effective gas price:", effGasPrice.toString(), "wei");
  console.log("Estimated gas cost:", fmtEth(ethers, gasCost));

  // After state
  const pendingAfter = (await mp.pending(PROVIDER, zero)) as bigint;
  const providerBalAfter = (await ethers.provider.getBalance(PROVIDER)) as bigint;
  const contractBalAfter = (await ethers.provider.getBalance(MARKETPLACE)) as bigint;

  console.log("Pending after (native):", fmtEth(ethers, pendingAfter));
  console.log("Provider balance after:", fmtEth(ethers, providerBalAfter));
  console.log("Contract balance after:", fmtEth(ethers, contractBalAfter));

  const providerDelta = providerBalAfter - providerBalBefore;
  const contractDelta = contractBalAfter - contractBalBefore;

  console.log("Provider Δ balance:", fmtEth(ethers, providerDelta));
  console.log("Contract Δ balance:", fmtEth(ethers, contractDelta));

  console.log(
    [
      "",
      "Expected outcomes:",
      "- pendingAfter == 0",
      "- contract balance decreases by ~pendingBefore",
      "- provider balance increases by (pendingBefore - gasCost) approximately",
    ].join("\n"),
  );
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
