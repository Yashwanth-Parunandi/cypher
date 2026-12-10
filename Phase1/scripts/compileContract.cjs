#!/usr/bin/env node
const fs = require('fs');
const path = require('path');
const solc = require('solc');

const contractPath = path.resolve(__dirname, '../src/contracts/CertVault.sol');
const abiOutPath = path.resolve(__dirname, '../src/contracts/CertVault.json');
const artifactOutPath = path.resolve(__dirname, '../src/contracts/CertVaultArtifact.json');

const source = fs.readFileSync(contractPath, 'utf8');

const input = {
  language: 'Solidity',
  sources: {
    'CertVault.sol': {
      content: source,
    },
  },
  settings: {
    optimizer: {
      enabled: true,
      runs: 200,
    },
    outputSelection: {
      '*': {
        '*': ['abi', 'evm.bytecode'],
      },
    },
  },
};

const output = JSON.parse(solc.compile(JSON.stringify(input)));

if (output.errors) {
  const fatalErrors = output.errors.filter((e) => e.severity === 'error');
  output.errors.forEach((err) => {
    console[err.severity === 'error' ? 'error' : 'warn'](err.formattedMessage);
  });
  if (fatalErrors.length > 0) {
    process.exit(1);
  }
}

const contract = output.contracts['CertVault.sol'].CertVault;
fs.writeFileSync(abiOutPath, JSON.stringify(contract.abi, null, 2) + '\n', 'utf8');
fs.writeFileSync(
  artifactOutPath,
  JSON.stringify(
    {
      contractName: 'CertVault',
      abi: contract.abi,
      bytecode: contract.evm.bytecode.object,
    },
    null,
    2
  ) + '\n',
  'utf8'
);

console.log('✅ Compiled CertVault.sol successfully');
console.log(`   ABI written to: ${abiOutPath}`);
console.log(`   Artifact written to: ${artifactOutPath}`);
