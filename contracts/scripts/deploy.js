// Deploys ForgeToken + ForgeRewards v2 and funds the reward pool.
//
//   cp .env.example .env   # fill DEPLOYER_PRIVATE_KEY and SIGNER_ADDRESS
//   npx hardhat run scripts/deploy.js --network amoy
//
// Env:
//   SIGNER_ADDRESS     address of the backend's NEW signing key (required)
//   EXISTING_TOKEN     reuse an already-deployed $FORGE token instead of deploying one
//   POOL_AMOUNT        $FORGE to move into the reward pool (default 50,000,000 = 50%)
//   MAX_CLAIM          per-claim cap in $FORGE   (default 1000)
//   DAILY_CAP          global daily cap in $FORGE (default 100000, 0 = none)
const { ethers, network } = require("hardhat");

async function main() {
  const [deployer] = await ethers.getSigners();
  const signerAddr = process.env.SIGNER_ADDRESS;
  if (!signerAddr || !ethers.isAddress(signerAddr)) throw new Error("Set SIGNER_ADDRESS to the backend signer's address");
  if (signerAddr.toLowerCase() === deployer.address.toLowerCase())
    throw new Error("Use a separate key for the backend signer, not the deployer/owner key");

  const E = (n) => ethers.parseEther(String(n));
  const pool = E(process.env.POOL_AMOUNT || "50000000");
  const maxClaim = E(process.env.MAX_CLAIM || "1000");
  const dailyCap = E(process.env.DAILY_CAP || "100000");

  console.log(`Network ${network.name}, deployer ${deployer.address}`);

  let token;
  if (process.env.EXISTING_TOKEN) {
    token = await ethers.getContractAt("ForgeToken", process.env.EXISTING_TOKEN);
    console.log("Using existing token", token.target);
  } else {
    token = await (await ethers.getContractFactory("ForgeToken")).deploy(deployer.address);
    await token.waitForDeployment();
    console.log("ForgeToken  ", token.target);
  }

  const rewards = await (await ethers.getContractFactory("ForgeRewards"))
    .deploy(token.target, signerAddr, deployer.address, maxClaim, dailyCap);
  await rewards.waitForDeployment();
  console.log("ForgeRewards", rewards.target);

  const tx = await token.transfer(rewards.target, pool);
  await tx.wait();
  console.log(`Funded pool with ${ethers.formatEther(pool)} FORGE`);

  console.log("\nPut these in the backend .env and frontend config:");
  console.log(`FORGE_TOKEN_ADDRESS=${token.target}`);
  console.log(`REWARDS_CONTRACT_ADDRESS=${rewards.target}`);
  console.log(`CHAIN_ID=${(await ethers.provider.getNetwork()).chainId}`);
}

main().catch((e) => { console.error(e); process.exit(1); });
