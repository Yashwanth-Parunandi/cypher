#!/usr/bin/env node
// Usage:
//   node scripts/deployContract.cjs
// Requires .env with PRIVATE_KEY and VITE_RPC_URL (or VITE_SEPOLIA_RPC_URL)

const { ethers } = require('ethers');
require('dotenv').config();

async function main() {
  const rpcUrl = process.env.VITE_RPC_URL || process.env.VITE_SEPOLIA_RPC_URL;
  const pk = process.env.PRIVATE_KEY;

  if (!rpcUrl) throw new Error('Missing VITE_RPC_URL or VITE_SEPOLIA_RPC_URL in .env');
  if (!pk) throw new Error('Missing PRIVATE_KEY in .env');

  const artifact = require('../src/contracts/CertVaultArtifact.json');
  const provider = new ethers.providers.JsonRpcProvider(rpcUrl);
  const wallet = new ethers.Wallet(pk, provider);

  console.log(`Deploying CertVault from: ${await wallet.getAddress()}`);
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, wallet);
  const contract = await factory.deploy();
  console.log('Deployment tx:', contract.deployTransaction.hash);
  await contract.deployed();

  console.log('✅ CertVault deployed at:', contract.address);
  console.log('Update VITE_CONTRACT_ADDRESS in .env with this address.');
}

main().catch((err) => {
  console.error('❌ Deployment failed:', err?.reason || err?.message || err);
  process.exit(1);
});
