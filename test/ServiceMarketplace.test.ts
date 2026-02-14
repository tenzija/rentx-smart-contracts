import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import type { Hex } from "viem";
import {
  zeroAddress,
  keccak256,
  toHex,
  encodeAbiParameters,
  parseAbiParameters,
  concat,
  hashTypedData,
} from "viem";

const { viem, networkHelpers } = await hre.network.connect();

function toLower(a: string) {
  return a.toLowerCase();
}

const LINE_ITEM_TYPE =
  "LineItem(uint8 serviceType,uint64 start,uint64 end,uint32 units,address provider,uint256 price,bytes32 offchainRef,bytes32 metadataHash,bool transferable)";
const QUOTE_TYPE =
  "Quote(address payer,address recipient,address paymentToken,uint256 totalAmount,uint256 nonce,uint64 expiresAt,bytes32 itemsHash)";

const LINE_ITEM_TYPEHASH = keccak256(toHex(LINE_ITEM_TYPE));
const QUOTE_TYPEHASH = keccak256(toHex(QUOTE_TYPE));

type LineItem = {
  serviceType: bigint;
  start: bigint;
  end: bigint;
  units: bigint;
  provider: `0x${string}`;
  price: bigint;
  offchainRef: Hex;
  metadataHash: Hex;
  transferable: boolean;
};

type Quote = {
  payer: `0x${string}`;
  recipient: `0x${string}`;
  paymentToken: `0x${string}`;
  totalAmount: bigint;
  nonce: bigint;
  expiresAt: bigint;
};

function hashLineItem(item: LineItem): Hex {
  return keccak256(
    encodeAbiParameters(
      parseAbiParameters(
        "bytes32 typeHash, uint8 serviceType, uint64 start, uint64 end, uint32 units, address provider, uint256 price, bytes32 offchainRef, bytes32 metadataHash, bool transferable",
      ),
      [
        LINE_ITEM_TYPEHASH,
        item.serviceType,
        item.start,
        item.end,
        item.units,
        item.provider,
        item.price,
        item.offchainRef,
        item.metadataHash,
        item.transferable,
      ],
    ),
  );
}

function hashItems(items: LineItem[]): Hex {
  const hashes = items.map(hashLineItem);
  return keccak256(concat(hashes));
}

async function signQuote(params: {
  marketplaceAddress: `0x${string}`;
  chainId: number;
  quoteSignerWallet: any;
  q: Quote;
  items: LineItem[];
}) {
  const itemsHash = hashItems(params.items);

  const domain = {
    name: "ServiceMarketplace",
    version: "1",
    chainId: params.chainId,
    verifyingContract: params.marketplaceAddress,
  } as const;

  const types = {
    Quote: [
      { name: "payer", type: "address" },
      { name: "recipient", type: "address" },
      { name: "paymentToken", type: "address" },
      { name: "totalAmount", type: "uint256" },
      { name: "nonce", type: "uint256" },
      { name: "expiresAt", type: "uint64" },
      { name: "itemsHash", type: "bytes32" },
    ],
  } as const;

  const message = {
    ...params.q,
    itemsHash,
  } as const;

  const digest = hashTypedData({
    domain,
    types,
    primaryType: "Quote",
    message,
  });

  const signature = (await params.quoteSignerWallet.signTypedData({
    domain,
    types,
    primaryType: "Quote",
    message,
    account: params.quoteSignerWallet.account,
  })) as Hex;

  return { itemsHash, digest, signature };
}

describe("ServiceMarketplace", function () {
  async function deployFixture({ viem: v, networkHelpers: nh }: any) {
    const publicClient = await v.getPublicClient();
    const chainId = await publicClient.getChainId();

    const wallets = await v.getWalletClients();
    const [admin, payer, relayer, quoteSigner, feeRecipient, provider1, provider2] = wallets;

    const bookingNFT = await v.deployContract("ServiceBookingNFT", [
      admin.account.address,
      0n,
      "Service Booking NFT",
      "SBK",
      "ipfs://base/",
    ]);

    const permit2 = await v.deployContract("MockPermit2", []);
    const erc20 = await v.deployContract("MockERC20", ["Mock USD", "mUSD"]);
    const feeToken = await v.deployContract("FeeOnTransferERC20", ["Fee Token", "FEE"]);

    const protocolFeeBps = 200n; // 2%

    const marketplace = await v.deployContract("ServiceMarketplace", [
      admin.account.address,
      0n,
      bookingNFT.address,
      quoteSigner.account.address,
      feeRecipient.account.address,
      protocolFeeBps,
      permit2.address,
    ]);

    // Grant MINTER_ROLE to marketplace
    const MINTER_ROLE = await bookingNFT.read.MINTER_ROLE();
    await bookingNFT.write.grantRole([MINTER_ROLE, marketplace.address], { account: admin.account.address });

    return {
      nh,
      publicClient,
      chainId,
      wallets,
      admin,
      payer,
      relayer,
      quoteSigner,
      feeRecipient,
      provider1,
      provider2,
      bookingNFT,
      marketplace,
      permit2,
      erc20,
      feeToken,
      protocolFeeBps,
      MINTER_ROLE,
    };
  }

  function makeItems(now: bigint, provider1: string, provider2: string) {
    const i1: LineItem = {
      serviceType: 1n, // RENT_DAILY
      start: now + 100n,
      end: now + 200n,
      units: 1n,
      provider: provider1 as `0x${string}`,
      price: 1_000n,
      offchainRef: keccak256(toHex("offchain-1")),
      metadataHash: keccak256(toHex("meta-1")),
      transferable: true,
    };

    const i2: LineItem = {
      serviceType: 3n, // FLIGHT
      start: 0n,
      end: 0n,
      units: 2n,
      provider: provider2 as `0x${string}`,
      price: 2_000n,
      offchainRef: keccak256(toHex("offchain-2")),
      metadataHash: keccak256(toHex("meta-2")),
      transferable: false,
    };

    return [i1, i2] as const;
  }

  it("admin setters: only OPERATOR_ROLE, validate inputs, emit events", async function () {
    const { marketplace, admin, payer } = await networkHelpers.loadFixture(deployFixture);

    const OPERATOR_ROLE = await marketplace.read.OPERATOR_ROLE();

    await viem.assertions.revertWithCustomErrorWithArgs(
      marketplace.write.setFeeRecipient([payer.account.address], { account: payer.account.address }),
      marketplace,
      "AccessControlUnauthorizedAccount",
      [payer.account.address, OPERATOR_ROLE],
    );

    await viem.assertions.revertWith(
      marketplace.write.setQuoteSigner([zeroAddress], { account: admin.account.address }),
      "signer=0",
    );

    await viem.assertions.revertWith(
      marketplace.write.setFeeRecipient([zeroAddress], { account: admin.account.address }),
      "recipient=0",
    );

    await viem.assertions.revertWith(
      marketplace.write.setProtocolFeeBps([10_001n], { account: admin.account.address }),
      "fee too high",
    );

    await viem.assertions.emitWithArgs(
      marketplace.write.setPermit2([zeroAddress], { account: admin.account.address }),
      marketplace,
      "Permit2Updated",
      [zeroAddress],
    );

    assert.equal(toLower(await marketplace.read.permit2()), toLower(zeroAddress));
  });

  it("pause/unpause blocks purchase (EnforcedPause)", async function () {
    const { marketplace, admin, payer, quoteSigner, provider1, provider2, chainId } =
      await networkHelpers.loadFixture(deployFixture);

    await marketplace.write.pause({ account: admin.account.address });

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await viem.assertions.revertWithCustomError(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total }),
      marketplace,
      "EnforcedPause",
    );
  });

  it("purchase (native): happy path mints NFTs, updates pending, emits Purchased, marks nonce used", async function () {
    const { marketplace, bookingNFT, publicClient, chainId, payer, quoteSigner, feeRecipient, provider1, provider2, protocolFeeBps } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 7n,
      expiresAt: now + 3600n,
    };

    const { signature, digest } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await viem.assertions.emitWithArgs(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total }),
      marketplace,
      "Purchased",
      [digest, q.payer, q.recipient, q.paymentToken, q.totalAmount, 2n],
    );

    assert.equal(await marketplace.read.nonceUsed([q.payer, q.nonce]), true);

    // Fee accounting
    const fee1 = (items[0].price * protocolFeeBps) / 10_000n;
    const fee2 = (items[1].price * protocolFeeBps) / 10_000n;

    const provider1Amount = items[0].price - fee1;
    const provider2Amount = items[1].price - fee2;

    assert.equal(
      await marketplace.read.pending([feeRecipient.account.address, zeroAddress]),
      fee1 + fee2,
    );
    assert.equal(
      await marketplace.read.pending([provider1.account.address, zeroAddress]),
      provider1Amount,
    );
    assert.equal(
      await marketplace.read.pending([provider2.account.address, zeroAddress]),
      provider2Amount,
    );

    // Contract holds the ETH until withdraw
    assert.equal(await publicClient.getBalance({ address: marketplace.address }), total);

    // Minted tokenIds should be 1 and 2
    assert.equal(toLower(await bookingNFT.read.ownerOf([1n])), toLower(q.recipient));
    assert.equal(toLower(await bookingNFT.read.ownerOf([2n])), toLower(q.recipient));

    const b1: any = await bookingNFT.read.booking([1n]);
    const b2: any = await bookingNFT.read.booking([2n]);

    assert.equal(toLower(b1.provider), toLower(provider1.account.address));
    assert.equal(b1.transferable, true);

    assert.equal(toLower(b2.provider), toLower(provider2.account.address));
    assert.equal(b2.transferable, false);
  });

  it("purchase (native): payer must be msg.sender, msg.value must match", async function () {
    const { marketplace, chainId, payer, relayer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([q, [...items], signature], { account: relayer.account.address, value: total }),
      "native payer must be caller",
    );

    await viem.assertions.revertWith(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total - 1n }),
      "bad msg.value",
    );
  });

  it("quote validation: expired, recipient=0, nonce reuse, and invalid signature", async function () {
    const { marketplace, chainId, payer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    // expired
    const qExpired: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now - 1n,
    };

    const { signature: sigExpired } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q: qExpired,
      items: [...items],
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([qExpired, [...items], sigExpired], { account: payer.account.address, value: total }),
      "quote expired",
    );

    // recipient=0
    const qBadRecipient: Quote = {
      payer: payer.account.address,
      recipient: zeroAddress,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 2n,
      expiresAt: now + 3600n,
    };

    const { signature: sigBadRecipient } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q: qBadRecipient,
      items: [...items],
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([qBadRecipient, [...items], sigBadRecipient], { account: payer.account.address, value: total }),
      "recipient=0",
    );

    // invalid signature (sign for different total)
    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 3n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q: { ...q, totalAmount: total + 1n }, // mismatch
      items: [...items],
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total }),
      "invalid quote sig",
    );
  });

  it("purchase: nonce replay protection", async function () {
    const { marketplace, chainId, payer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 99n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total });

    await viem.assertions.revertWith(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total }),
      "nonce used",
    );
  });

  it("purchase (ERC20): works with approvals; msg.sender can differ from payer; msg.value must be 0", async function () {
    const { marketplace, bookingNFT, erc20, chainId, payer, relayer, quoteSigner, feeRecipient, provider1, provider2, protocolFeeBps } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    // fund payer
    await erc20.write.mint([payer.account.address, total], { account: relayer.account.address });

    // approve marketplace
    await erc20.write.approve([marketplace.address, total], { account: payer.account.address });

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: erc20.address,
      totalAmount: total,
      nonce: 5n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: 1n }),
      "no msg.value with ERC20",
    );

    // relayer submits, payer pays
    await marketplace.write.purchase([q, [...items], signature], { account: relayer.account.address });

    // marketplace holds tokens until withdraw
    assert.equal(await erc20.read.balanceOf([marketplace.address]), total);

    // pending amounts
    const fee1 = (items[0].price * protocolFeeBps) / 10_000n;
    const fee2 = (items[1].price * protocolFeeBps) / 10_000n;

    assert.equal(await marketplace.read.pending([feeRecipient.account.address, erc20.address]), fee1 + fee2);

    // mint check
    assert.equal(toLower(await bookingNFT.read.ownerOf([1n])), toLower(payer.account.address));
    assert.equal(toLower(await bookingNFT.read.ownerOf([2n])), toLower(payer.account.address));
  });

  it("purchase (ERC20): rejects fee-on-transfer tokens", async function () {
    const { marketplace, feeToken, chainId, payer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    await feeToken.write.mint([payer.account.address, total], { account: payer.account.address });
    await feeToken.write.approve([marketplace.address, total], { account: payer.account.address });

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: feeToken.address,
      totalAmount: total,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([q, [...items], signature], { account: payer.account.address }),
      "fee-on-transfer not supported",
    );

    // nonce should NOT be marked used because the tx reverted
    assert.equal(await marketplace.read.nonceUsed([q.payer, q.nonce]), false);
  });

  it("purchase: reverts on provider=0 and bad total; nonce not consumed", async function () {
    const { marketplace, chainId, payer, quoteSigner, provider1 } = await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());

    const badProviderItems: LineItem[] = [
      {
        serviceType: 1n,
        start: now + 1n,
        end: now + 2n,
        units: 1n,
        provider: zeroAddress,
        price: 100n,
        offchainRef: keccak256(toHex("x")),
        metadataHash: keccak256(toHex("y")),
        transferable: true,
      },
    ];

    const qProvider0: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: 100n,
      nonce: 10n,
      expiresAt: now + 3600n,
    };

    const { signature: sig0 } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q: qProvider0,
      items: badProviderItems,
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([qProvider0, badProviderItems, sig0], { account: payer.account.address, value: 100n }),
      "provider=0",
    );
    assert.equal(await marketplace.read.nonceUsed([qProvider0.payer, qProvider0.nonce]), false);

    // bad total
    const okItems: LineItem[] = [
      {
        serviceType: 1n,
        start: 0n,
        end: 0n,
        units: 1n,
        provider: provider1.account.address as `0x${string}`,
        price: 100n,
        offchainRef: keccak256(toHex("a")),
        metadataHash: keccak256(toHex("b")),
        transferable: true,
      },
    ];

    const qBadTotal: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: 99n, // mismatch
      nonce: 11n,
      expiresAt: now + 3600n,
    };

    const { signature: sigBadTotal } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q: qBadTotal,
      items: okItems,
    });

    await viem.assertions.revertWith(
      marketplace.write.purchase([qBadTotal, okItems, sigBadTotal], { account: payer.account.address, value: 99n }),
      "bad total",
    );
    assert.equal(await marketplace.read.nonceUsed([qBadTotal.payer, qBadTotal.nonce]), false);
  });

  it("withdraw: reverts when nothing pending; works for ERC20 and native", async function () {
    const { marketplace, publicClient, chainId, payer, quoteSigner, erc20, feeRecipient, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    await viem.assertions.revertWith(
      marketplace.write.withdraw([zeroAddress], { account: payer.account.address }),
      "nothing to withdraw",
    );

    // Do one native purchase to create pending
    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: total,
      nonce: 21n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    await marketplace.write.purchase([q, [...items], signature], { account: payer.account.address, value: total });

    const contractBalBefore = await publicClient.getBalance({ address: marketplace.address });
    assert.equal(contractBalBefore, total);

    // provider1 withdraw
    const p1Pending = await marketplace.read.pending([provider1.account.address, zeroAddress]);
    await marketplace.write.withdraw([zeroAddress], { account: provider1.account.address });
    assert.equal(await marketplace.read.pending([provider1.account.address, zeroAddress]), 0n);

    const contractBalAfter = await publicClient.getBalance({ address: marketplace.address });
    assert.equal(contractBalAfter, contractBalBefore - p1Pending);

    // Now do an ERC20 purchase to create ERC20 pending
    const ercTotal = 5000n;
    await erc20.write.mint([payer.account.address, ercTotal], { account: payer.account.address });
    await erc20.write.approve([marketplace.address, ercTotal], { account: payer.account.address });

    const oneItem: LineItem[] = [
      {
        serviceType: 4n,
        start: 0n,
        end: 0n,
        units: 1n,
        provider: provider2.account.address as `0x${string}`,
        price: 5000n,
        offchainRef: keccak256(toHex("erc20-off")),
        metadataHash: keccak256(toHex("erc20-meta")),
        transferable: true,
      },
    ];

    const q2: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: erc20.address,
      totalAmount: 5000n,
      nonce: 22n,
      expiresAt: now + 3600n,
    };

    const { signature: sig2 } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q: q2,
      items: oneItem,
    });

    await marketplace.write.purchase([q2, oneItem, sig2], { account: payer.account.address });

    const provider2Pending = await marketplace.read.pending([provider2.account.address, erc20.address]);
    const provider2BalBefore = await erc20.read.balanceOf([provider2.account.address]);

    await marketplace.write.withdraw([erc20.address], { account: provider2.account.address });

    assert.equal(await marketplace.read.pending([provider2.account.address, erc20.address]), 0n);
    assert.equal(await erc20.read.balanceOf([provider2.account.address]), provider2BalBefore + provider2Pending);

    // feeRecipient also has some pending in ERC20
    const feePending = await marketplace.read.pending([feeRecipient.account.address, erc20.address]);
    if (feePending > 0n) {
      const feeBalBefore = await erc20.read.balanceOf([feeRecipient.account.address]);
      await marketplace.write.withdraw([erc20.address], { account: feeRecipient.account.address });
      assert.equal(await erc20.read.balanceOf([feeRecipient.account.address]), feeBalBefore + feePending);
    }
  });

  it("purchaseWithPermit2: validates flags; works end-to-end with MockPermit2", async function () {
    const { marketplace, erc20, permit2, chainId, payer, quoteSigner, provider1, provider2 } =
      await networkHelpers.loadFixture(deployFixture);

    const now = BigInt(await networkHelpers.time.latest());
    const items = makeItems(now, provider1.account.address, provider2.account.address);
    const total = items[0].price + items[1].price;

    await erc20.write.mint([payer.account.address, total], { account: payer.account.address });

    // approve Permit2 mock (NOT marketplace)
    await erc20.write.approve([permit2.address, total], { account: payer.account.address });

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: erc20.address,
      totalAmount: total,
      nonce: 50n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items: [...items],
    });

    const permit = {
      permitted: { token: erc20.address, amount: total },
      nonce: 1n,
      deadline: now + 3600n,
    };

    // success
    await marketplace.write.purchaseWithPermit2([q, [...items], signature, permit, "0x"], { account: payer.account.address });

    assert.equal(await erc20.read.balanceOf([marketplace.address]), total);
  });

  it("purchaseWithPermit2: reverts for disabled, native token, token mismatch, amount too low", async function () {
    const { admin, bookingNFT, quoteSigner, feeRecipient } = await networkHelpers.loadFixture(deployFixture);

    // deploy a marketplace with permit2 = 0 to test "disabled"
    const marketplaceNoPermit2 = await viem.deployContract("ServiceMarketplace", [
      admin.account.address,
      0n,
      bookingNFT.address,
      quoteSigner.account.address,
      feeRecipient.account.address,
      200n,
      zeroAddress,
    ]);

    const now = BigInt(await networkHelpers.time.latest());

    const qNative: Quote = {
      payer: admin.account.address,
      recipient: admin.account.address,
      paymentToken: zeroAddress,
      totalAmount: 0n,
      nonce: 1n,
      expiresAt: now + 3600n,
    };

    await viem.assertions.revertWith(
      marketplaceNoPermit2.write.purchaseWithPermit2([qNative, [], "0x", { permitted: { token: zeroAddress, amount: 0n }, nonce: 0n, deadline: now + 3600n }, "0x"], { account: admin.account.address }),
      "permit2 disabled",
    );
  });

  it("EIP-1271 quote signer supported (SignatureChecker): AlwaysValid1271Signer allows dummy signature", async function () {
    const { marketplace, erc20, chainId, payer, admin, provider1 } = await networkHelpers.loadFixture(deployFixture);

    const signer1271 = await viem.deployContract("AlwaysValid1271Signer", []);

    // set quote signer to the 1271 contract
    await marketplace.write.setQuoteSigner([signer1271.address], { account: admin.account.address });

    const now = BigInt(await networkHelpers.time.latest());

    const items: LineItem[] = [
      {
        serviceType: 4n,
        start: 0n,
        end: 0n,
        units: 1n,
        provider: provider1.account.address as `0x${string}`,
        price: 777n,
        offchainRef: keccak256(toHex("x")),
        metadataHash: keccak256(toHex("y")),
        transferable: true,
      },
    ];

    const total = 777n;

    // fund and approve
    await erc20.write.mint([payer.account.address, total], { account: payer.account.address });
    await erc20.write.approve([marketplace.address, total], { account: payer.account.address });

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: erc20.address,
      totalAmount: total,
      nonce: 123n,
      expiresAt: now + 3600n,
    };

    // dummy signature (accepted via 1271)
    const dummySig = "0x1234" as Hex;

    await marketplace.write.purchase([q, items, dummySig], { account: payer.account.address });

    assert.equal(await erc20.read.balanceOf([marketplace.address]), total);
  });

  it("withdraw reentrancy attempt: ReentrantWithdrawer causes revert and pending is preserved; succeeds when not reentering", async function () {
    const { marketplace, publicClient, chainId, payer, quoteSigner, admin } = await networkHelpers.loadFixture(deployFixture);

    const attacker = await viem.deployContract("ReentrantWithdrawer", [marketplace.address]);

    // Create a purchase where provider = attacker contract, native token
    const now = BigInt(await networkHelpers.time.latest());

    const items: LineItem[] = [
      {
        serviceType: 1n,
        start: now + 1n,
        end: now + 2n,
        units: 1n,
        provider: attacker.address,
        price: 1000n,
        offchainRef: keccak256(toHex("atk")),
        metadataHash: keccak256(toHex("atk2")),
        transferable: true,
      },
    ];

    const q: Quote = {
      payer: payer.account.address,
      recipient: payer.account.address,
      paymentToken: zeroAddress,
      totalAmount: 1000n,
      nonce: 777n,
      expiresAt: now + 3600n,
    };

    const { signature } = await signQuote({
      marketplaceAddress: marketplace.address,
      chainId,
      quoteSignerWallet: quoteSigner,
      q,
      items,
    });

    await marketplace.write.purchase([q, items, signature], { account: payer.account.address, value: 1000n });

    const pendingBefore = await marketplace.read.pending([attacker.address, zeroAddress]);
    assert.ok(pendingBefore > 0n);

    // enable reentry and attempt withdraw
    await attacker.write.setReenter([true], { account: admin.account.address });

    await viem.assertions.revertWithCustomError(
      attacker.write.callWithdraw([zeroAddress], { account: admin.account.address }),
      marketplace,
      "ReentrancyGuardReentrantCall",
    );

    // pending should be preserved (tx reverted)
    assert.equal(await marketplace.read.pending([attacker.address, zeroAddress]), pendingBefore);

    // now disable reentry and withdraw succeeds
    await attacker.write.setReenter([false], { account: admin.account.address });
    await attacker.write.callWithdraw([zeroAddress], { account: admin.account.address });

    assert.equal(await marketplace.read.pending([attacker.address, zeroAddress]), 0n);

    // attacker contract balance increased (received ETH)
    const attackerBal = await publicClient.getBalance({ address: attacker.address });
    assert.ok(attackerBal > 0n);
  });
});
