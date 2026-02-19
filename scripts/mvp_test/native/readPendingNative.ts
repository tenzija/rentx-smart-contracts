//// npx hardhat run scripts/mvp_test/native/readPendingNative.ts --network sepolia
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

function fmtEth(ethers: any, wei: bigint): string {
  return `${ethers.formatEther(wei)} ETH (${wei.toString()} wei)`;
}

async function main() {
  // Hardhat v3: get ethers from the connected network object
  const { ethers } = await hre.network.connect();

  // Required
  const MARKETPLACE = mustEnv("MARKETPLACE");

  // Optional
  const PROVIDER = optEnv("PROVIDER");
  const FEE_RECIPIENT = optEnv("FEE_RECIPIENT");
  const PAYER = optEnv("PAYER");
  const NONCE = optEnv("NONCE");

  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function nonceUsed(address payer, uint256 nonce) view returns (bool)",
  ] as const;

  const mp = new ethers.Contract(MARKETPLACE, MARKETPLACE_ABI, ethers.provider);
  const zero = ethers.ZeroAddress;

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);

  // Contract ETH balance
  const contractBal = await ethers.provider.getBalance(MARKETPLACE);
  console.log("Contract balance (native):", fmtEth(ethers, contractBal));

  // Pending balances
  if (PROVIDER) {
    const p = (await mp.pending(PROVIDER, zero)) as bigint;
    console.log("Pending provider (native):", PROVIDER, "=>", fmtEth(ethers, p));
  } else {
    console.log("Pending provider (native): (skipped) set PROVIDER");
  }

  if (FEE_RECIPIENT) {
    const f = (await mp.pending(FEE_RECIPIENT, zero)) as bigint;
    console.log("Pending feeRecipient (native):", FEE_RECIPIENT, "=>", fmtEth(ethers, f));
  } else {
    console.log("Pending feeRecipient (native): (skipped) set FEE_RECIPIENT");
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
