//// npx hardhat deploy --network sepolia --tags full-deployment
import { isAddress } from "ethers";
import { artifacts, deployScript } from "../../rocketh/deploy.js";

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

export default deployScript(
  async (env: any) => {
    const { namedAccounts } = env;
    const { deployer } = namedAccounts;

    // rocketh/hardhat-deploy v2 style helpers
    const getOrNull =
      typeof env.getOrNull === "function"
        ? env.getOrNull.bind(env)
        : async (name: string) => {
            try {
              return await env.get(name);
            } catch {
              return null;
            }
          };

    const waitConfirmations = Number(envStr("WAIT_CONFIRMATIONS", "1"));

    console.log("Deploy ServiceBookingNFT + ServiceMarketplace (full-deployment)");
    console.log("Deployer:", deployer);
    console.log("waitConfirmations:", waitConfirmations);
    console.log("Network:", env.network?.name ?? "unknown");

    // ------------------------------------------------------------
    // Configuration (env-first; sane defaults)
    // ------------------------------------------------------------
    const finalAdmin =
      getEnvAddress("RENTX_FINAL_ADMIN", "SERVICE_FINAL_ADMIN", "FINAL_ADMIN") ?? deployer;

    const adminDelayStr = envStr("RENTX_ADMIN_DELAY", "0");
    const adminDelay = BigInt(adminDelayStr);

    const nftName = envStr("RENTX_NFT_NAME", "Service Booking NFT");
    const nftSymbol = envStr("RENTX_NFT_SYMBOL", "SBK");
    const baseUri = envStr("RENTX_BASE_URI", "ipfs://base/");

    const quoteSigner = getEnvAddress("RENTX_QUOTE_SIGNER", "QUOTE_SIGNER") ?? deployer;
    const feeRecipient = getEnvAddress("RENTX_FEE_RECIPIENT", "FEE_RECIPIENT") ?? deployer;

    const protocolFeeBpsStr = envStr("RENTX_PROTOCOL_FEE_BPS", "200");
    const protocolFeeBps = BigInt(protocolFeeBpsStr);

    // Permit2 is indeed deployed on Sepolia at this address.
    // (Verified contract on Sepolia Etherscan.)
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

    const bookingNFTDep =
      existingNft?.address ??
      (await env.deploy("ServiceBookingNFT", {
        account: deployer,
        artifact: artifacts.ServiceBookingNFT,
        args: [deployer, adminDelay, nftName, nftSymbol, baseUri],
        confirmations: waitConfirmations,
      }));

    const bookingNFT =
      existingNft?.address
        ? existingNft
        : bookingNFTDep;

    console.log("ServiceBookingNFT address:", bookingNFT.address);

    // ------------------------------------------------------------
    // Deploy / Attach ServiceMarketplace
    // ------------------------------------------------------------
    const existingMkt = await getOrNull("ServiceMarketplace");

    const marketplaceDep =
      existingMkt?.address ??
      (await env.deploy("ServiceMarketplace", {
        account: deployer,
        artifact: artifacts.ServiceMarketplace,
        args: [
          deployer,
          adminDelay,
          bookingNFT.address,
          quoteSigner,
          feeRecipient,
          protocolFeeBps,
          permit2,
        ],
        confirmations: waitConfirmations,
      }));

    const marketplace =
      existingMkt?.address
        ? existingMkt
        : marketplaceDep;

    console.log("ServiceMarketplace address:", marketplace.address);

    // ------------------------------------------------------------
    // Wire: grant ServiceBookingNFT.MINTER_ROLE to marketplace
    // ------------------------------------------------------------
    const MINTER_ROLE = await callWithRetry(
      () =>
        env.read(bookingNFT, {
          functionName: "MINTER_ROLE",
          args: [],
        }),
      "ServiceBookingNFT.MINTER_ROLE()"
    );

    const hasMinter = await callWithRetry(
      () =>
        env.read(bookingNFT, {
          functionName: "hasRole",
          args: [MINTER_ROLE, marketplace.address],
        }),
      "ServiceBookingNFT.hasRole(MINTER_ROLE, marketplace)"
    );

    if (!hasMinter) {
      console.log("Granting MINTER_ROLE to marketplace...");
      await env.execute(bookingNFT, {
        functionName: "grantRole",
        args: [MINTER_ROLE, marketplace.address],
        account: deployer,
        confirmations: waitConfirmations,
      });
    } else {
      console.log("MINTER_ROLE already granted to marketplace.");
    }

    // ------------------------------------------------------------
    // Optional: grant ops roles + begin admin transfer
    // ------------------------------------------------------------
    if (finalAdmin.toLowerCase() !== deployer.toLowerCase()) {
      const MANAGER_ROLE = await env.read(bookingNFT, { functionName: "MANAGER_ROLE", args: [] });
      const PAUSER_ROLE_NFT = await env.read(bookingNFT, { functionName: "PAUSER_ROLE", args: [] });

      const OPERATOR_ROLE = await env.read(marketplace, { functionName: "OPERATOR_ROLE", args: [] });
      const PAUSER_ROLE_MKT = await env.read(marketplace, { functionName: "PAUSER_ROLE", args: [] });

      const ensureRole = async (dep: any, role: any, who: string, label: string) => {
        const already = await env.read(dep, { functionName: "hasRole", args: [role, who] });
        if (!already) {
          console.log(`Granting ${label} to ${who}...`);
          await env.execute(dep, {
            functionName: "grantRole",
            args: [role, who],
            account: deployer,
            confirmations: waitConfirmations,
          });
        }
      };

      await ensureRole(bookingNFT, MANAGER_ROLE, finalAdmin, "MANAGER_ROLE");
      await ensureRole(bookingNFT, PAUSER_ROLE_NFT, finalAdmin, "PAUSER_ROLE (NFT)");
      await ensureRole(marketplace, OPERATOR_ROLE, finalAdmin, "OPERATOR_ROLE");
      await ensureRole(marketplace, PAUSER_ROLE_MKT, finalAdmin, "PAUSER_ROLE (MKT)");

      const doBeginTransfer = ["1", "true", "yes"].includes(
        envStr("RENTX_BEGIN_ADMIN_TRANSFER", "0").toLowerCase()
      );

      if (doBeginTransfer) {
        console.log("Beginning DEFAULT_ADMIN_ROLE transfer to finalAdmin (2-step)...");

        await env.execute(bookingNFT, {
          functionName: "beginDefaultAdminTransfer",
          args: [finalAdmin],
          account: deployer,
          confirmations: waitConfirmations,
        });

        await env.execute(marketplace, {
          functionName: "beginDefaultAdminTransfer",
          args: [finalAdmin],
          account: deployer,
          confirmations: waitConfirmations,
        });

        console.log(
          `NOTE: finalAdmin must call acceptDefaultAdminTransfer() on BOTH contracts after the delay (adminDelay=${adminDelayStr}s).`
        );
      }
    }

    console.log("Deployment complete.");
    console.log("ServiceBookingNFT:", bookingNFT.address);
    console.log("ServiceMarketplace:", marketplace.address);
  },
  {
    tags: ["full-deployment", "service-marketplace", "erc721", "marketplace"],
  }
);
