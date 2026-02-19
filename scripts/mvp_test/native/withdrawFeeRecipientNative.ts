//// npx hardhat run scripts/mvp_test/native/withdrawFeeRecipientNative.ts --network sepolia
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
  const FEE_RECIPIENT = mustEnv("FEE_RECIPIENT");

  const MARKETPLACE_ABI = [
    "function pending(address payee, address token) view returns (uint256)",
    "function withdraw(address token)",
    "event Withdrawal(address indexed payee, address indexed token, uint256 amount)",
  ] as const;

  const mpRead = new ethers.Contract(MARKETPLACE, MARKETPLACE_ABI, ethers.provider);

  const net = await ethers.provider.getNetwork();
  console.log("Network:", { name: net.name, chainId: net.chainId.toString() });
  console.log("Marketplace:", MARKETPLACE);
  console.log("FeeRecipient:", FEE_RECIPIENT);

  const zero = ethers.ZeroAddress;

  // Sanity: ensure the signer is actually the feeRecipient (avoid accidental withdraw attempt)
  const feeSigner = await ethers.getSigner(FEE_RECIPIENT);

  const signerAddr = await feeSigner.getAddress();
  if (signerAddr.toLowerCase() !== FEE_RECIPIENT.toLowerCase()) {
    throw new Error(
      `Signer mismatch. Connected signer=${signerAddr} but FEE_RECIPIENT=${FEE_RECIPIENT}. ` +
        `On sepolia your hardhat.config.ts uses accounts=[SEPOLIA_PRIVATE_KEY]; ` +
        `set SEPOLIA_PRIVATE_KEY to the feeRecipient wallet's private key for this script.`,
    );
  }

  const mp = mpRead.connect(feeSigner) as any;

  // Pre-state
  const pendingBefore = (await mpRead.pending(FEE_RECIPIENT, zero)) as bigint;
  console.log("Pending feeRecipient (native) BEFORE:", fmtEth(ethers, pendingBefore));

  if (pendingBefore === 0n) {
    console.log("Nothing to withdraw (pending=0). Exiting.");
    return;
  }

  const feeBalBefore = await ethers.provider.getBalance(FEE_RECIPIENT);
  const contractBalBefore = await ethers.provider.getBalance(MARKETPLACE);

  console.log("FeeRecipient balance BEFORE:", fmtEth(ethers, feeBalBefore));
  console.log("Contract balance BEFORE:", fmtEth(ethers, contractBalBefore));

  // Withdraw
  const tx = await mp.withdraw(zero);
  console.log("withdraw() tx:", tx.hash);

  const receipt = await tx.wait();

  // Try to decode Withdrawal event amount (best-effort)
  let withdrawnAmount: bigint | null = null;
  try {
    for (const log of receipt.logs ?? []) {
      try {
        const parsed = mpRead.interface.parseLog(log);
        if (parsed?.name === "Withdrawal") {
          const payee = String(parsed.args?.payee ?? "");
          const token = String(parsed.args?.token ?? "");
          const amount = BigInt(parsed.args?.amount ?? 0);
          if (payee.toLowerCase() === FEE_RECIPIENT.toLowerCase() && token.toLowerCase() === zero.toLowerCase()) {
            withdrawnAmount = amount;
            break;
          }
        }
      } catch {
        // ignore non-matching logs
      }
    }
  } catch {
    // ignore
  }

  // Post-state
  const pendingAfter = (await mpRead.pending(FEE_RECIPIENT, zero)) as bigint;
  const feeBalAfter = await ethers.provider.getBalance(FEE_RECIPIENT);
  const contractBalAfter = await ethers.provider.getBalance(MARKETPLACE);

  console.log("Pending feeRecipient (native) AFTER:", fmtEth(ethers, pendingAfter));
  console.log("FeeRecipient balance AFTER:", fmtEth(ethers, feeBalAfter));
  console.log("Contract balance AFTER:", fmtEth(ethers, contractBalAfter));

  if (withdrawnAmount !== null) {
    console.log("Withdrawal event amount:", fmtEth(ethers, withdrawnAmount));
  } else {
    console.log("Withdrawal event amount: (could not parse; check tx in explorer)");
  }

  // Minimal correctness checks (don’t overfit balance math due to gas)
  if (pendingAfter !== 0n) throw new Error("Expected pending AFTER to be 0");

  // Contract balance should drop by exactly the withdrawn amount (native transfer)
  // If we couldn't parse the event, we at least assert it decreased.
  if (withdrawnAmount !== null) {
    const drop = contractBalBefore - contractBalAfter;
    if (drop !== withdrawnAmount) {
      throw new Error(
        `Unexpected contract balance drop. Expected ${withdrawnAmount.toString()} got ${drop.toString()}`,
      );
    }
  } else {
    if (contractBalAfter >= contractBalBefore) {
      throw new Error("Expected contract balance to decrease after withdrawal");
    }
  }

  console.log("✅ FeeRecipient native withdrawal complete.");
}

main().catch((err) => {
  console.error(err);
  process.exitCode = 1;
});
