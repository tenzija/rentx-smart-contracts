import { JsonRpcProvider, Wallet, Contract, isAddress, parseUnits, formatUnits } from "ethers";

// ----- helpers (same pattern as your example) -----
const sleep = (ms: number) => new Promise((res) => setTimeout(res, ms));

function envStr(key: string, fallback: string) {
  const v = process.env[key];
  return v === undefined || v === null || v === "" ? fallback : v;
}

function getEnvAddress(...keys: string[]) {
  for (const k of keys) {
    const v = process.env[k];
    if (v && isAddress(v)) return v;
  }
  return null;
}

async function legacyFeeOverrides(provider: JsonRpcProvider) {
  const feeData = await provider.getFeeData().catch(() => null);

  const envGwei = process.env.SPROUTLY_GAS_PRICE_GWEI;
  const gasPrice = envGwei
    ? parseUnits(envGwei, "gwei")
    : feeData?.gasPrice ?? parseUnits("2", "gwei");

  return { gasPrice, type: 0 as const };
}

async function callWithRetry<T>(
  fn: () => Promise<T>,
  label?: string,
  attempts = 5,
  delayMs = 5000
): Promise<T> {
  let lastErr: any;
  for (let i = 1; i <= attempts; i++) {
    try {
      if (label) console.log(`[${label}] attempt ${i}/${attempts}`);
      return await fn();
    } catch (err: any) {
      lastErr = err;
      console.log(
        `[${label}] failed attempt ${i}/${attempts}:`,
        err?.error?.message || err?.reason || err?.message || err
      );
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw lastErr;
}

async function sendTxWithRetry(
  txFn: () => Promise<any>,
  label: string,
  attempts = 10,
  delayMs = 5000,
  confirmations = 1
) {
  let lastErr: any;
  for (let i = 1; i <= attempts; i++) {
    try {
      process.stdout.write(`[${label}] sending tx (attempt ${i}/${attempts})...\r`);
      const tx = await txFn();
      process.stdout.write(
        `[${label}] sending tx (attempt ${i}/${attempts})... ${tx.hash}\n`
      );
      const receipt = await tx.wait(confirmations);
      console.log(`[${label}] success: ${receipt.hash ?? receipt.transactionHash ?? tx.hash}`);
      return receipt;
    } catch (err: any) {
      lastErr = err;
      const hash = err?.transaction?.hash || err?.receipt?.transactionHash;
      console.log(
        `[${label}] failed tx attempt ${i}/${attempts}${hash ? ` (hash ${hash})` : ""}:`,
        err?.error?.message || err?.reason || err?.message || err
      );
      if (i < attempts) await sleep(delayMs);
    }
  }
  throw lastErr;
}

// ----- main deployment script -----
const func: any = async function (hre: any) {
  // ✅ hardhat-deploy v2/rocketh: getOrNull is on hre (env), NOT necessarily on hre.deployments
  const deployments = hre.deployments ?? {};
  const deploy = deployments.deploy;
  if (typeof deploy !== "function") {
    throw new Error(
      "hre.deployments.deploy is not available. Ensure hardhat-deploy plugin is enabled in hardhat.config.ts."
    );
  }

  const getOrNull =
    typeof hre.getOrNull === "function"
      ? hre.getOrNull.bind(hre)
      : typeof deployments.getOrNull === "function"
      ? deployments.getOrNull.bind(deployments)
      : typeof deployments.get === "function"
      ? async (name: string) => {
          try {
            return await deployments.get(name);
          } catch {
            return null;
          }
        }
      : async () => null;

  const getExtendedArtifact =
    typeof deployments.getExtendedArtifact === "function"
      ? deployments.getExtendedArtifact.bind(deployments)
      : async (name: string) => {
          if (!hre.artifacts?.readArtifact) {
            throw new Error("Cannot load artifacts: hre.artifacts.readArtifact is missing.");
          }
          return await hre.artifacts.readArtifact(name);
        };

  // Build provider + signer directly from network config / env
  const rpcUrl: string | undefined =
    (hre.network?.config as any)?.url || process.env.SEPOLIA_RPC_URL || process.env.RPC_URL;

  let pk: string | undefined = process.env.SEPOLIA_PRIVATE_KEY || process.env.PRIVATE_KEY;

  if (!rpcUrl) {
    throw new Error(
      "Missing RPC url. Set SEPOLIA_RPC_URL (or RPC_URL) or configure network.url in hardhat.config.ts"
    );
  }
  if (!pk) {
    throw new Error("Missing private key. Set SEPOLIA_PRIVATE_KEY (or PRIVATE_KEY).");
  }
  if (!pk.startsWith("0x")) pk = `0x${pk}`;

  const provider = new JsonRpcProvider(rpcUrl);
  const signer = new Wallet(pk, provider);

  const net = await provider.getNetwork().catch(() => null);

  console.log("Deploy ServiceBookingNFT + ServiceMarketplace (full-deployment)");

  const bal = await provider.getBalance(signer.address);

  const waitConfirmations = Number(envStr("WAIT_CONFIRMATIONS", "1"));
  const feeOv = await legacyFeeOverrides(provider);

  console.log("Deployer:", signer.address);
  console.log("Deployer balance:", bal.toString());
  console.log("Using gasPrice(gwei):", formatUnits(feeOv.gasPrice, "gwei"));
  console.log("waitConfirmations:", waitConfirmations);
  console.log("Network:", hre.name ?? hre.network?.name ?? "unknown");
  console.log("chainId:", net?.chainId?.toString?.() ?? "unknown");

  // ------------------------------------------------------------
  // Configuration (env-first; sane defaults)
  // ------------------------------------------------------------
  const finalAdmin =
    getEnvAddress("RENTX_FINAL_ADMIN", "SERVICE_FINAL_ADMIN", "FINAL_ADMIN") ?? signer.address;

  const adminDelayStr = envStr("RENTX_ADMIN_DELAY", "0");
  const adminDelay = BigInt(adminDelayStr);

  const nftName = envStr("RENTX_NFT_NAME", "Service Booking NFT");
  const nftSymbol = envStr("RENTX_NFT_SYMBOL", "SBK");
  const baseUri = envStr("RENTX_BASE_URI", "ipfs://base/");

  const quoteSigner = getEnvAddress("RENTX_QUOTE_SIGNER", "QUOTE_SIGNER") ?? signer.address;
  const feeRecipient = getEnvAddress("RENTX_FEE_RECIPIENT", "FEE_RECIPIENT") ?? signer.address;

  const protocolFeeBpsStr = envStr("RENTX_PROTOCOL_FEE_BPS", "200");
  const protocolFeeBps = BigInt(protocolFeeBpsStr);

  const permit2 = envStr("RENTX_PERMIT2", "0x000000000022D473030F116dDEE9F6B43aC78BA3");

  console.log("Configured finalAdmin:", finalAdmin);
  console.log("Configured quoteSigner:", quoteSigner);
  console.log("Configured feeRecipient:", feeRecipient);
  console.log("Configured protocolFeeBps:", protocolFeeBpsStr);
  console.log("Configured permit2:", permit2);

  if (!isAddress(finalAdmin)) throw new Error(`finalAdmin invalid: ${finalAdmin}`);
  if (!isAddress(quoteSigner)) throw new Error(`quoteSigner invalid: ${quoteSigner}`);
  if (!isAddress(feeRecipient)) throw new Error(`feeRecipient invalid: ${feeRecipient}`);
  if (!isAddress(permit2)) throw new Error(`permit2 invalid: ${permit2}`);

  // ------------------------------------------------------------
  // Deploy / Attach ServiceBookingNFT
  // ------------------------------------------------------------
  const existingNft = await getOrNull("ServiceBookingNFT");
  const bookingNFTDep = existingNft?.address
    ? existingNft
    : await deploy("ServiceBookingNFT", {
        from: signer.address,
        log: true,
        args: [signer.address, adminDelay, nftName, nftSymbol, baseUri],
        gasPrice: feeOv.gasPrice,
        waitConfirmations,
      });

  const bookingNFTAddress = bookingNFTDep.address;
  console.log("ServiceBookingNFT address:", bookingNFTAddress);

  const bookingNftArtifact = await getExtendedArtifact("ServiceBookingNFT");
  const bookingNFT = new Contract(bookingNFTAddress, bookingNftArtifact.abi, signer);

  // ------------------------------------------------------------
  // Deploy / Attach ServiceMarketplace
  // ------------------------------------------------------------
  const existingMkt = await getOrNull("ServiceMarketplace");
  const marketplaceDep = existingMkt?.address
    ? existingMkt
    : await deploy("ServiceMarketplace", {
        from: signer.address,
        log: true,
        args: [signer.address, adminDelay, bookingNFTAddress, quoteSigner, feeRecipient, protocolFeeBps, permit2],
        gasPrice: feeOv.gasPrice,
        waitConfirmations,
      });

  const marketplaceAddress = marketplaceDep.address;
  console.log("ServiceMarketplace address:", marketplaceAddress);

  const marketplaceArtifact = await getExtendedArtifact("ServiceMarketplace");
  const marketplace = new Contract(marketplaceAddress, marketplaceArtifact.abi, signer);

  // ------------------------------------------------------------
  // Wire: grant ServiceBookingNFT.MINTER_ROLE to marketplace
  // ------------------------------------------------------------
  const MINTER_ROLE = await callWithRetry(
    () => bookingNFT.MINTER_ROLE(),
    "ServiceBookingNFT.MINTER_ROLE()"
  );
  const hasMinter = await callWithRetry(
    () => bookingNFT.hasRole(MINTER_ROLE, marketplaceAddress),
    "ServiceBookingNFT.hasRole(MINTER_ROLE, marketplace)"
  );

  if (!hasMinter) {
    await sendTxWithRetry(
      () => bookingNFT.grantRole(MINTER_ROLE, marketplaceAddress, { ...feeOv }),
      `ServiceBookingNFT.grantRole(MINTER_ROLE, ${marketplaceAddress})`,
      10,
      5000,
      waitConfirmations
    );
  } else {
    console.log("MINTER_ROLE already granted to marketplace.");
  }

  // ------------------------------------------------------------
  // Optional: grant ops roles to finalAdmin
  // ------------------------------------------------------------
  if (finalAdmin.toLowerCase() !== signer.address.toLowerCase()) {
    const MANAGER_ROLE = await callWithRetry(
      () => bookingNFT.MANAGER_ROLE(),
      "ServiceBookingNFT.MANAGER_ROLE()"
    );
    const PAUSER_ROLE_NFT = await callWithRetry(
      () => bookingNFT.PAUSER_ROLE(),
      "ServiceBookingNFT.PAUSER_ROLE()"
    );

    const OPERATOR_ROLE = await callWithRetry(
      () => marketplace.OPERATOR_ROLE(),
      "ServiceMarketplace.OPERATOR_ROLE()"
    );
    const PAUSER_ROLE_MKT = await callWithRetry(
      () => marketplace.PAUSER_ROLE(),
      "ServiceMarketplace.PAUSER_ROLE()"
    );

    if (!(await bookingNFT.hasRole(MANAGER_ROLE, finalAdmin))) {
      await sendTxWithRetry(
        () => bookingNFT.grantRole(MANAGER_ROLE, finalAdmin, { ...feeOv }),
        `ServiceBookingNFT.grantRole(MANAGER_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }

    if (!(await bookingNFT.hasRole(PAUSER_ROLE_NFT, finalAdmin))) {
      await sendTxWithRetry(
        () => bookingNFT.grantRole(PAUSER_ROLE_NFT, finalAdmin, { ...feeOv }),
        `ServiceBookingNFT.grantRole(PAUSER_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }

    if (!(await marketplace.hasRole(OPERATOR_ROLE, finalAdmin))) {
      await sendTxWithRetry(
        () => marketplace.grantRole(OPERATOR_ROLE, finalAdmin, { ...feeOv }),
        `ServiceMarketplace.grantRole(OPERATOR_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }

    if (!(await marketplace.hasRole(PAUSER_ROLE_MKT, finalAdmin))) {
      await sendTxWithRetry(
        () => marketplace.grantRole(PAUSER_ROLE_MKT, finalAdmin, { ...feeOv }),
        `ServiceMarketplace.grantRole(PAUSER_ROLE, ${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );
    }

    const doBeginTransfer = ["1", "true", "yes"].includes(
      envStr("RENTX_BEGIN_ADMIN_TRANSFER", "0").toLowerCase()
    );

    if (doBeginTransfer) {
      console.log("Beginning DEFAULT_ADMIN_ROLE transfer to finalAdmin (2-step)...");

      await sendTxWithRetry(
        () => bookingNFT.beginDefaultAdminTransfer(finalAdmin, { ...feeOv }),
        `ServiceBookingNFT.beginDefaultAdminTransfer(${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );

      await sendTxWithRetry(
        () => marketplace.beginDefaultAdminTransfer(finalAdmin, { ...feeOv }),
        `ServiceMarketplace.beginDefaultAdminTransfer(${finalAdmin})`,
        10,
        5000,
        waitConfirmations
      );

      console.log(
        `NOTE: finalAdmin must call acceptDefaultAdminTransfer() on BOTH contracts after the delay (adminDelay=${adminDelayStr}s).`
      );
    }
  }

  console.log("Deployment complete.");
  console.log("ServiceBookingNFT:", bookingNFTAddress);
  console.log("ServiceMarketplace:", marketplaceAddress);
};

(func as any).skip = async () => false;
(func as any).tags = ["full-deployment", "service-marketplace", "erc721", "marketplace"];

export default func;
