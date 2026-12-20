const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseEther(String(n));

async function deploy() {
  const [owner, signer, alice, bob, mallory] = await ethers.getSigners();
  const Token = await ethers.getContractFactory("ForgeToken");
  const token = await Token.deploy(owner.address);
  const Rewards = await ethers.getContractFactory("ForgeRewards");
  const rewards = await Rewards.deploy(token.target, signer.address, owner.address, E(1000), E(5000));
  await token.transfer(rewards.target, E(50_000_000));
  return { owner, signer, alice, bob, mallory, token, rewards };
}

async function voucher(rewards, signer, to, amount, claimId, deadline) {
  const { chainId } = await ethers.provider.getNetwork();
  const domain = { name: "ForgeRewards", version: "2", chainId, verifyingContract: rewards.target };
  const types = {
    Claim: [
      { name: "to", type: "address" },
      { name: "amount", type: "uint256" },
      { name: "claimId", type: "uint256" },
      { name: "deadline", type: "uint256" },
    ],
  };
  return signer.signTypedData(domain, types, { to, amount, claimId, deadline });
}

describe("ForgeToken", () => {
  it("mints exactly 100M to the treasury and has no mint function", async () => {
    const { token, owner, rewards } = await deploy();
    expect(await token.totalSupply()).to.equal(E(100_000_000));
    expect(await token.balanceOf(owner.address) + await token.balanceOf(rewards.target)).to.equal(E(100_000_000));
    expect(token.mint).to.equal(undefined);
  });
});

describe("ForgeRewards", () => {
  it("pays a valid voucher once", async () => {
    const { rewards, signer, alice, token } = await deploy();
    const deadline = (await time.latest()) + 600;
    const sig = await voucher(rewards, signer, alice.address, E(10), 1, deadline);
    await expect(rewards.connect(alice).claim(E(10), 1, deadline, sig))
      .to.emit(rewards, "Claimed").withArgs(alice.address, 1, E(10));
    expect(await token.balanceOf(alice.address)).to.equal(E(10));
    expect(await rewards.claimed(1)).to.equal(true);
  });

  it("rejects replaying the same voucher", async () => {
    const { rewards, signer, alice } = await deploy();
    const deadline = (await time.latest()) + 600;
    const sig = await voucher(rewards, signer, alice.address, E(10), 7, deadline);
    await rewards.connect(alice).claim(E(10), 7, deadline, sig);
    await expect(rewards.connect(alice).claim(E(10), 7, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "AlreadyClaimed");
  });

  it("allows the same amount twice with different claimIds (old contract could not)", async () => {
    const { rewards, signer, alice, token } = await deploy();
    const deadline = (await time.latest()) + 600;
    for (const id of [11, 12]) {
      const sig = await voucher(rewards, signer, alice.address, E(5), id, deadline);
      await rewards.connect(alice).claim(E(5), id, deadline, sig);
    }
    expect(await token.balanceOf(alice.address)).to.equal(E(10));
  });

  it("rejects a voucher used by a different wallet (front-running / theft)", async () => {
    const { rewards, signer, alice, mallory } = await deploy();
    const deadline = (await time.latest()) + 600;
    const sig = await voucher(rewards, signer, alice.address, E(10), 2, deadline);
    await expect(rewards.connect(mallory).claim(E(10), 2, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "InvalidSignature");
  });

  it("rejects a tampered amount", async () => {
    const { rewards, signer, alice } = await deploy();
    const deadline = (await time.latest()) + 600;
    const sig = await voucher(rewards, signer, alice.address, E(10), 3, deadline);
    await expect(rewards.connect(alice).claim(E(999), 3, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "InvalidSignature");
  });

  it("rejects a voucher signed by anyone but the signer", async () => {
    const { rewards, mallory, alice } = await deploy();
    const deadline = (await time.latest()) + 600;
    const sig = await voucher(rewards, mallory, alice.address, E(10), 4, deadline);
    await expect(rewards.connect(alice).claim(E(10), 4, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "InvalidSignature");
  });

  it("rejects expired vouchers", async () => {
    const { rewards, signer, alice } = await deploy();
    const deadline = (await time.latest()) + 60;
    const sig = await voucher(rewards, signer, alice.address, E(10), 5, deadline);
    await time.increase(120);
    await expect(rewards.connect(alice).claim(E(10), 5, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "Expired");
  });

  it("enforces per-claim max and the daily cap", async () => {
    const { rewards, signer, alice } = await deploy();
    const deadline = (await time.latest()) + 600;
    let sig = await voucher(rewards, signer, alice.address, E(1001), 6, deadline);
    await expect(rewards.connect(alice).claim(E(1001), 6, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "AmountTooLarge");
    for (let i = 0; i < 5; i++) {
      sig = await voucher(rewards, signer, alice.address, E(1000), 100 + i, deadline);
      await rewards.connect(alice).claim(E(1000), 100 + i, deadline, sig);
    }
    sig = await voucher(rewards, signer, alice.address, E(1), 200, deadline);
    await expect(rewards.connect(alice).claim(E(1), 200, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "DailyCapReached");
  });

  it("owner can pause, rotate the signer and sweep; others cannot", async () => {
    const { rewards, signer, alice, bob, owner, token } = await deploy();
    await expect(rewards.connect(alice).pause()).to.be.revertedWithCustomError(rewards, "OwnableUnauthorizedAccount");
    await rewards.pause();
    const deadline = (await time.latest()) + 600;
    let sig = await voucher(rewards, signer, alice.address, E(1), 8, deadline);
    await expect(rewards.connect(alice).claim(E(1), 8, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "EnforcedPause");
    await rewards.unpause();
    await rewards.setSigner(bob.address);
    await expect(rewards.connect(alice).claim(E(1), 8, deadline, sig))
      .to.be.revertedWithCustomError(rewards, "InvalidSignature");
    sig = await voucher(rewards, bob, alice.address, E(1), 8, deadline);
    await rewards.connect(alice).claim(E(1), 8, deadline, sig);
    const before = await token.balanceOf(owner.address);
    await rewards.sweep(token.target, owner.address, E(1));
    expect(await token.balanceOf(owner.address)).to.equal(before + E(1));
  });

  it("hashClaim matches the EIP-712 digest the backend signs", async () => {
    const { rewards, alice } = await deploy();
    const { chainId } = await ethers.provider.getNetwork();
    const domain = { name: "ForgeRewards", version: "2", chainId, verifyingContract: rewards.target };
    const types = { Claim: [
      { name: "to", type: "address" }, { name: "amount", type: "uint256" },
      { name: "claimId", type: "uint256" }, { name: "deadline", type: "uint256" } ] };
    const v = { to: alice.address, amount: E(3), claimId: 9, deadline: 123 };
    expect(await rewards.hashClaim(v.to, v.amount, v.claimId, v.deadline))
      .to.equal(ethers.TypedDataEncoder.hash(domain, types, v));
  });
});
