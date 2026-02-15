import { task } from "hardhat/config";
import { ArgumentType } from "hardhat/types/arguments";
import fs from "node:fs";
import path from "node:path";

type DeployArgs = {
  admin: string;
  adminDelay: string;
  nftName: string;
  nftSymbol: string;
  baseUri: string;
  quoteSigner: string;
  feeRecipient: string;
  protocolFeeBps: string;
  permit2: string;
};

task("deploy", "Deploy ServiceBookingNFT + ServiceMarketplace")
  .addOption({
    name: "admin",
    description: "Default admin address (defaults to deployer)",
    type: ArgumentType.STRING,
    defaultValue: "0xe0a4BE872F0d628e16871818f415C9fb62bA17A4",
  })
  .addOption({
    name: "adminDelay",
    description: "AccessControlDefaultAdminRules delay in seconds (uint48)",
    type: ArgumentType.STRING,
    defaultValue: "0",
  })
  .addOption({
    name: "nftName",
    description: "NFT name",
    type: ArgumentType.STRING,
    defaultValue: "Service Booking NFT",
  })
  .addOption({
    name: "nftSymbol",
    description: "NFT symbol",
    type: ArgumentType.STRING,
    defaultValue: "SBK",
  })
  .addOption({
    name: "baseUri",
    description: "Base token URI",
    type: ArgumentType.STRING,
    defaultValue: "ipfs://base/",
  })
  .addOption({
    name: "quoteSigner",
    description: "EIP-712 quote signer address (defaults to deployer)",
    type: ArgumentType.STRING,
    defaultValue: "0xe0a4BE872F0d628e16871818f415C9fb62bA17A4",
  })
  .addOption({
    name: "feeRecipient",
    description: "Protocol fee recipient (defaults to deployer)",
    type: ArgumentType.STRING,
    defaultValue: "0xe0a4BE872F0d628e16871818f415C9fb62bA17A4",
  })
  .addOption({
    name: "protocolFeeBps",
    description: "Protocol fee in bps (uint96)",
    type: ArgumentType.STRING,
    defaultValue: "200",
  })
  .addOption({
    name: "permit2",
    description: "Permit2 address (set to 0x000...0 to disable)",
    type: ArgumentType.STRING,
    defaultValue: "0x000000000022D473030F116dDEE9F6B43aC78BA3",
  })
  // Hardhat v3: setAction expects a LAZY loader that returns { default: actionFn }
  .setAction(async () => ({
    default: async (args: DeployArgs, hre: any) => {
      const { ethers } = await hre.network.connect();

      const [deployer] = await ethers.getSigners();
      const network = await ethers.provider.getNetwork();

      const admin = args.admin?.trim() ? args.admin.trim() : deployer.address;
      const quoteSigner = args.quoteSigner?.trim() ? args.quoteSigner.trim() : deployer.address;
      const feeRecipient = args.feeRecipient?.trim() ? args.feeRecipient.trim() : deployer.address;

      const adminDelay = BigInt(args.adminDelay);
      const nftName = args.nftName;
      const nftSymbol = args.nftSymbol;
      const baseUri = args.baseUri;

      const protocolFeeBps = BigInt(args.protocolFeeBps);
      const permit2 = args.permit2;

      // Basic validation
      if (!ethers.isAddress(admin)) throw new Error(`admin is not a valid address: ${admin}`);
      if (!ethers.isAddress(quoteSigner)) throw new Error(`quoteSigner is not a valid address: ${quoteSigner}`);
      if (!ethers.isAddress(feeRecipient)) throw new Error(`feeRecipient is not a valid address: ${feeRecipient}`);
      if (!ethers.isAddress(permit2)) throw new Error(`permit2 is not a valid address: ${permit2}`);

      console.log(`\nNetwork: ${hre.network.name} (chainId=${network.chainId})`);
      console.log(`Deployer: ${deployer.address}`);

      // 1) Deploy ServiceBookingNFT
      console.log("\nDeploying ServiceBookingNFT...");
      const bookingNFT = await ethers.deployContract("ServiceBookingNFT", [
        admin,
        adminDelay,
        nftName,
        nftSymbol,
        baseUri,
      ]);
      await bookingNFT.waitForDeployment();
      const bookingNFTAddress = await bookingNFT.getAddress();
      console.log(`ServiceBookingNFT deployed: ${bookingNFTAddress}`);

      // 2) Deploy ServiceMarketplace
      console.log("\nDeploying ServiceMarketplace...");
      const marketplace = await ethers.deployContract("ServiceMarketplace", [
        admin,
        adminDelay,
        bookingNFTAddress,
        quoteSigner,
        feeRecipient,
        protocolFeeBps,
        permit2,
      ]);
      await marketplace.waitForDeployment();
      const marketplaceAddress = await marketplace.getAddress();
      console.log(`ServiceMarketplace deployed: ${marketplaceAddress}`);

      // 3) Grant MINTER_ROLE to marketplace
      console.log("\nGranting MINTER_ROLE to marketplace...");
      const MINTER_ROLE = await bookingNFT.MINTER_ROLE();
      const grantTx = await bookingNFT.connect(deployer).grantRole(MINTER_ROLE, marketplaceAddress);
      const grantRcpt = await grantTx.wait();
      console.log(`MINTER_ROLE granted in tx: ${grantRcpt?.hash}`);

      // 4) Save deployment info
      const outDir = path.join(process.cwd(), "deployments");
      fs.mkdirSync(outDir, { recursive: true });

      const outFile = path.join(outDir, `${hre.network.name}.json`);
      const payload = {
        network: hre.network.name,
        chainId: network.chainId.toString(),
        deployer: deployer.address,
        timestamp: new Date().toISOString(),
        contracts: {
          ServiceBookingNFT: {
            address: bookingNFTAddress,
            constructorArgs: {
              defaultAdmin: admin,
              adminDelay: adminDelay.toString(),
              name: nftName,
              symbol: nftSymbol,
              baseURI: baseUri,
            },
          },
          ServiceMarketplace: {
            address: marketplaceAddress,
            constructorArgs: {
              defaultAdmin: admin,
              adminDelay: adminDelay.toString(),
              bookingNFT: bookingNFTAddress,
              quoteSigner,
              feeRecipient,
              protocolFeeBps: protocolFeeBps.toString(),
              permit2,
            },
          },
        },
      };

      fs.writeFileSync(outFile, JSON.stringify(payload, null, 2), "utf-8");
      console.log(`\nSaved deployment to: ${outFile}\n`);
    },
  }))
  .build();
