import assert from "node:assert/strict";
import { describe, it } from "node:test";
import hre from "hardhat";
import { keccak256, toHex } from "viem";

const { viem, networkHelpers } = await hre.network.connect();

function toLower(a: string) {
  return a.toLowerCase();
}

// IERC5192 interfaceId = selector of locked(uint256) since it has 1 function
const IERC5192_ID = keccak256(toHex("locked(uint256)")).slice(0, 10);

describe("ServiceBookingNFT", function () {
  async function deployFixture({ viem: v }: any) {
    const publicClient = await v.getPublicClient();
    const wallets = await v.getWalletClients();
    const [admin, alice, bob, minter] = wallets;

    const nft = await v.deployContract("ServiceBookingNFT", [
      admin.account.address,
      0n, // adminDelay
      "Service Booking NFT",
      "SBK",
      "ipfs://base/",
    ]);

    const MINTER_ROLE = await nft.read.MINTER_ROLE();
    const MANAGER_ROLE = await nft.read.MANAGER_ROLE();
    const PAUSER_ROLE = await nft.read.PAUSER_ROLE();

    return {
      publicClient,
      wallets,
      admin,
      alice,
      bob,
      minter,
      nft,
      MINTER_ROLE,
      MANAGER_ROLE,
      PAUSER_ROLE,
    };
  }

  function sampleInput(overrides?: Partial<any>) {
    return {
      serviceType: 1n, // RENT_DAILY
      start: 1000n,
      end: 2000n,
      units: 3n,
      provider: "0x000000000000000000000000000000000000dEaD",
      offchainRef: keccak256(toHex("offchain-ref-1")),
      metadataHash: keccak256(toHex("metadata-1")),
      transferable: true,
      ...overrides,
    };
  }

  it("deployment: assigns MANAGER_ROLE & PAUSER_ROLE to default admin; supports interfaces", async function () {
    const { nft, admin, MANAGER_ROLE, PAUSER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    assert.equal(await nft.read.hasRole([MANAGER_ROLE, admin.account.address]), true);
    assert.equal(await nft.read.hasRole([PAUSER_ROLE, admin.account.address]), true);

    // ERC-721 interface id
    assert.equal(await nft.read.supportsInterface(["0x80ac58cd"]), true);

    // ERC-4906
    assert.equal(await nft.read.supportsInterface(["0x49064906"]), true);

    // ERC-5192
    assert.equal(await nft.read.supportsInterface([IERC5192_ID as `0x${string}`]), true);

    // sanity: random interface id is false
    assert.equal(await nft.read.supportsInterface(["0xffffffff"]), false);
  });

  it("booking()/locked() revert for non-existent tokenId", async function () {
    const { nft } = await networkHelpers.loadFixture(deployFixture);

    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.read.booking([1n]),
      nft,
      "ERC721NonexistentToken",
      [1n],
    );

    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.read.locked([1n]),
      nft,
      "ERC721NonexistentToken",
      [1n],
    );
  });

  it("only MINTER_ROLE can mint and mintBatch", async function () {
    const { nft, alice, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    const input = sampleInput();

    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.write.mint([alice.account.address, input], { account: alice.account.address }),
      nft,
      "AccessControlUnauthorizedAccount",
      [alice.account.address, MINTER_ROLE],
    );

    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.write.mintBatch([alice.account.address, [input]], { account: alice.account.address }),
      nft,
      "AccessControlUnauthorizedAccount",
      [alice.account.address, MINTER_ROLE],
    );
  });

  it("mint: stores booking data, status=PENDING, tokenURI uses baseURI, emits Unlocked when transferable", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    // grant MINTER_ROLE
    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });

    const input = sampleInput({ transferable: true });

    await viem.assertions.emitWithArgs(
      nft.write.mint([alice.account.address, input], { account: minter.account.address }),
      nft,
      "Unlocked",
      [1n],
    );

    assert.equal(toLower(await nft.read.ownerOf([1n])), toLower(alice.account.address));

    const data: any = await nft.read.booking([1n]);

    // status is PENDING (0)
    assert.equal(BigInt(data.status), 0n);
    assert.equal(BigInt(data.serviceType), input.serviceType);
    assert.equal(BigInt(data.start), input.start);
    assert.equal(BigInt(data.end), input.end);
    assert.equal(BigInt(data.units), input.units);
    assert.equal(toLower(data.provider), toLower(input.provider));
    assert.equal(data.offchainRef, input.offchainRef);
    assert.equal(data.metadataHash, input.metadataHash);
    assert.equal(data.transferable, true);

    assert.equal(await nft.read.locked([1n]), false);
    assert.equal(await nft.read.tokenURI([1n]), "ipfs://base/1");
  });

  it("mint: emits Locked when transferable=false, and transfer is blocked by TransferLocked", async function () {
    const { nft, admin, alice, bob, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });

    const input = sampleInput({ transferable: false });

    await viem.assertions.emitWithArgs(
      nft.write.mint([alice.account.address, input], { account: minter.account.address }),
      nft,
      "Locked",
      [1n],
    );

    assert.equal(await nft.read.locked([1n]), true);

    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.write.transferFrom([alice.account.address, bob.account.address, 1n], { account: alice.account.address }),
      nft,
      "TransferLocked",
      [1n],
    );
  });

  it("mintBatch: mints sequential tokenIds and stores per-token data", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });

    const inputs = [
      sampleInput({ serviceType: 0n, transferable: true, offchainRef: keccak256(toHex("a")) }),
      sampleInput({ serviceType: 4n, transferable: false, offchainRef: keccak256(toHex("b")) }),
      sampleInput({ serviceType: 3n, transferable: true, offchainRef: keccak256(toHex("c")) }),
    ];

    await nft.write.mintBatch([alice.account.address, inputs], { account: minter.account.address });

    assert.equal(toLower(await nft.read.ownerOf([1n])), toLower(alice.account.address));
    assert.equal(toLower(await nft.read.ownerOf([2n])), toLower(alice.account.address));
    assert.equal(toLower(await nft.read.ownerOf([3n])), toLower(alice.account.address));

    const b1: any = await nft.read.booking([1n]);
    const b2: any = await nft.read.booking([2n]);
    const b3: any = await nft.read.booking([3n]);

    assert.equal(BigInt(b1.serviceType), 0n);
    assert.equal(b1.transferable, true);

    assert.equal(BigInt(b2.serviceType), 4n);
    assert.equal(b2.transferable, false);

    assert.equal(BigInt(b3.serviceType), 3n);
    assert.equal(b3.transferable, true);

    assert.equal(await nft.read.tokenURI([3n]), "ipfs://base/3");
  });

  it("pause blocks mint and transfers (EnforcedPause)", async function () {
    const { nft, admin, alice, bob, minter, MINTER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });

    // mint a TRANSFERABLE token so pause hits Pausable check, not TransferLocked
    await nft.write.mint([alice.account.address, sampleInput({ transferable: true })], { account: minter.account.address });

    await nft.write.pause({ account: admin.account.address });
    assert.equal(await nft.read.paused(), true);

    await viem.assertions.revertWithCustomError(
      nft.write.mint([alice.account.address, sampleInput()], { account: minter.account.address }),
      nft,
      "EnforcedPause",
    );

    await viem.assertions.revertWithCustomError(
      nft.write.transferFrom([alice.account.address, bob.account.address, 1n], { account: alice.account.address }),
      nft,
      "EnforcedPause",
    );

    await nft.write.unpause({ account: admin.account.address });
    assert.equal(await nft.read.paused(), false);

    // transfer now succeeds
    await nft.write.transferFrom([alice.account.address, bob.account.address, 1n], { account: alice.account.address });
    assert.equal(toLower(await nft.read.ownerOf([1n])), toLower(bob.account.address));
  });

  it("setStatus & setMetadataHash: only MANAGER_ROLE, emits MetadataUpdate, reverts for missing token", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE, MANAGER_ROLE } = await networkHelpers.loadFixture(deployFixture);

    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });
    await nft.write.mint([alice.account.address, sampleInput()], { account: minter.account.address });

    // non-manager blocked
    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.write.setStatus([1n, 1n], { account: alice.account.address }),
      nft,
      "AccessControlUnauthorizedAccount",
      [alice.account.address, MANAGER_ROLE],
    );

    await viem.assertions.emitWithArgs(
      nft.write.setStatus([1n, 1n], { account: admin.account.address }), // CONFIRMED
      nft,
      "MetadataUpdate",
      [1n],
    );

    const after1: any = await nft.read.booking([1n]);
    assert.equal(BigInt(after1.status), 1n);

    const newHash = keccak256(toHex("new-hash"));

    await viem.assertions.emitWithArgs(
      nft.write.setMetadataHash([1n, newHash], { account: admin.account.address }),
      nft,
      "MetadataUpdate",
      [1n],
    );

    const after2: any = await nft.read.booking([1n]);
    assert.equal(after2.metadataHash, newHash);

    // missing token
    await viem.assertions.revertWithCustomErrorWithArgs(
      nft.write.setStatus([999n, 1n], { account: admin.account.address }),
      nft,
      "ERC721NonexistentToken",
      [999n],
    );
  });

  it("setTransferable: toggles lock/unlock, emits Locked/Unlocked + MetadataUpdate; no-op emits nothing", async function () {
    const { nft, admin, alice, bob, minter, MINTER_ROLE, publicClient } = await networkHelpers.loadFixture(deployFixture);

    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });

    await nft.write.mint([alice.account.address, sampleInput({ transferable: false })], { account: minter.account.address });
    assert.equal(await nft.read.locked([1n]), true);

    // unlock -> should emit Unlocked
    await viem.assertions.emitWithArgs(
      nft.write.setTransferable([1n, true], { account: admin.account.address }),
      nft,
      "Unlocked",
      [1n],
    );

    assert.equal(await nft.read.locked([1n]), false);

    // transfer now succeeds
    await nft.write.transferFrom([alice.account.address, bob.account.address, 1n], { account: alice.account.address });
    assert.equal(toLower(await nft.read.ownerOf([1n])), toLower(bob.account.address));

    // lock again -> emit Locked
    await viem.assertions.emitWithArgs(
      nft.write.setTransferable([1n, false], { account: admin.account.address }),
      nft,
      "Locked",
      [1n],
    );

    // no-op: setting same value should emit nothing
    const fromBlock = (await publicClient.getBlockNumber()) + 1n;
    await nft.write.setTransferable([1n, false], { account: admin.account.address });

    const metaEvents = await publicClient.getContractEvents({
      address: nft.address,
      abi: nft.abi,
      eventName: "MetadataUpdate",
      fromBlock,
      strict: true,
    });

    // no MetadataUpdate emitted on no-op
    assert.equal(metaEvents.length, 0);
  });

  it("setBaseURI emits BatchMetadataUpdate; edge case with 0 mints emits (1,0)", async function () {
    const { nft, admin, publicClient } = await networkHelpers.loadFixture(deployFixture);

    const fromBlock = (await publicClient.getBlockNumber()) + 1n;
    await nft.write.setBaseURI(["ipfs://newbase/"], { account: admin.account.address });

    const events = await publicClient.getContractEvents({
      address: nft.address,
      abi: nft.abi,
      eventName: "BatchMetadataUpdate",
      fromBlock,
      strict: true,
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].args._fromTokenId, 1n);
    assert.equal(events[0].args._toTokenId, 0n);
  });

  it("setBaseURI updates tokenURI for existing tokens and emits BatchMetadataUpdate(1,lastId)", async function () {
    const { nft, admin, alice, minter, MINTER_ROLE, publicClient } = await networkHelpers.loadFixture(deployFixture);

    await nft.write.grantRole([MINTER_ROLE, minter.account.address], { account: admin.account.address });

    await nft.write.mint([alice.account.address, sampleInput()], { account: minter.account.address });
    await nft.write.mint([alice.account.address, sampleInput({ offchainRef: keccak256(toHex("x2")) })], { account: minter.account.address });

    assert.equal(await nft.read.tokenURI([1n]), "ipfs://base/1");
    assert.equal(await nft.read.tokenURI([2n]), "ipfs://base/2");

    const fromBlock = (await publicClient.getBlockNumber()) + 1n;
    await nft.write.setBaseURI(["ipfs://new/"], { account: admin.account.address });

    assert.equal(await nft.read.tokenURI([1n]), "ipfs://new/1");
    assert.equal(await nft.read.tokenURI([2n]), "ipfs://new/2");

    const events = await publicClient.getContractEvents({
      address: nft.address,
      abi: nft.abi,
      eventName: "BatchMetadataUpdate",
      fromBlock,
      strict: true,
    });

    assert.equal(events.length, 1);
    assert.equal(events[0].args._fromTokenId, 1n);
    assert.equal(events[0].args._toTokenId, 2n);
  });
});
