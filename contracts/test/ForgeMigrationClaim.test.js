const { expect } = require("chai");
const { ethers } = require("hardhat");
const { time } = require("@nomicfoundation/hardhat-network-helpers");

const E = (n) => ethers.parseEther(String(n));
const coder = ethers.AbiCoder.defaultAbiCoder();

// Same leaf and tree format as supabase/functions/api/migration.ts
const leafOf = (i, account, amount) => ethers.keccak256(ethers.concat([ethers.keccak256(coder.encode(["uint256", "address", "uint256"], [i, account, amount]))]));
const pair = (a, b) => ethers.keccak256(ethers.concat(a.toLowerCase() < b.toLowerCase() ? [a, b] : [b, a]));
function tree(leaves) {
  const layers = [leaves];
  while (layers.at(-1).length > 1) {
    const p = layers.at(-1), n = [];
    for (let i = 0; i < p.length; i += 2) n.push(i + 1 < p.length ? pair(p[i], p[i + 1]) : p[i]);
    layers.push(n);
  }
  const proof = (idx) => { const out = []; let i = idx; for (let l = 0; l < layers.length - 1; l++) { const s = i ^ 1; if (s < layers[l].length) out.push(layers[l][s]); i >>= 1; } return out; };
  return { root: layers.at(-1)[0], proof };
}

async function deploy() {
  const [owner, alice, bob, carol, mallory] = await ethers.getSigners();
  const token = await (await ethers.getContractFactory("ForgeToken")).deploy(owner.address);
  const allocs = [[0, alice.address, E(17)], [1, bob.address, E(20)], [2, carol.address, E(3)]];
  const t = tree(allocs.map(([i, a, v]) => leafOf(i, a, v)));
  const deadline = (await time.latest()) + 30 * 86400;
  const claim = await (await ethers.getContractFactory("ForgeMigrationClaim")).deploy(token.target, t.root, deadline, owner.address);
  await token.transfer(claim.target, E(40));
  return { owner, alice, bob, carol, mallory, token, claim, allocs, t, deadline };
}

describe("ForgeMigrationClaim", () => {
  it("pays each snapshot allocation once, to the snapshot wallet", async () => {
    const { alice, bob, mallory, token, claim, allocs, t } = await deploy();
    await expect(claim.connect(mallory).claim(0, alice.address, E(17), t.proof(0))).to.emit(claim, "Claimed").withArgs(0, alice.address, E(17));
    expect(await token.balanceOf(alice.address)).to.equal(E(17));
    expect(await token.balanceOf(mallory.address)).to.equal(0);
    await expect(claim.connect(alice).claim(0, alice.address, E(17), t.proof(0))).to.be.revertedWithCustomError(claim, "AlreadyClaimed");
    await claim.connect(bob).claim(1, bob.address, E(20), t.proof(1));
    expect(await claim.isClaimed(1)).to.equal(true);
    expect(await claim.isClaimed(2)).to.equal(false);
    void allocs;
  });

  it("rejects a changed amount, a different wallet or a wrong index", async () => {
    const { alice, mallory, claim, t } = await deploy();
    await expect(claim.claim(0, alice.address, E(170), t.proof(0))).to.be.revertedWithCustomError(claim, "InvalidProof");
    await expect(claim.claim(0, mallory.address, E(17), t.proof(0))).to.be.revertedWithCustomError(claim, "InvalidProof");
    await expect(claim.claim(1, alice.address, E(17), t.proof(0))).to.be.revertedWithCustomError(claim, "InvalidProof");
  });

  it("can be paused by the owner only, and swept only after the deadline", async () => {
    const { owner, alice, carol, mallory, token, claim, t, deadline } = await deploy();
    await expect(claim.connect(mallory).pause()).to.be.revertedWithCustomError(claim, "OwnableUnauthorizedAccount");
    await claim.pause();
    await expect(claim.claim(0, alice.address, E(17), t.proof(0))).to.be.revertedWithCustomError(claim, "EnforcedPause");
    await claim.unpause();
    await claim.claim(2, carol.address, E(3), t.proof(2));
    await expect(claim.sweep(owner.address)).to.be.revertedWithCustomError(claim, "ClaimWindowOpen");
    await time.increaseTo(deadline + 1);
    await expect(claim.claim(0, alice.address, E(17), t.proof(0))).to.be.revertedWithCustomError(claim, "ClaimWindowClosed");
    const before = await token.balanceOf(owner.address);
    await claim.sweep(owner.address);
    expect((await token.balanceOf(owner.address)) - before).to.equal(E(37));
  });
});
