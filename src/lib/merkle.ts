import { ethers } from 'ethers';

export interface MerkleTreeResult {
  root: string;
  leaves: string[];
  proofs: Record<string, string[]>;
}

/**
 * Sort-pair Keccak-256 combiner matching OpenZeppelin / Solidity verifyBatchProof.
 */
function hashPair(a: string, b: string): string {
  const [left, right] = a.toLowerCase() <= b.toLowerCase() ? [a, b] : [b, a];
  return ethers.utils.solidityKeccak256(['bytes32', 'bytes32'], [left, right]);
}

/**
 * Compute a deterministic leaf hash from a normalized IPFS CID.
 * Matches CertVault.sol: keccak256(abi.encodePacked(normalizedIpfsHash))
 */
export function hashCertificateLeaf(normalizedIpfsHash: string): string {
  return ethers.utils.solidityKeccak256(['string'], [normalizedIpfsHash.trim()]);
}

/**
 * Build a binary sorted-pair Merkle tree over an array of normalized IPFS CIDs.
 */
export function buildCertificateMerkleTree(normalizedIpfsHashes: string[]): MerkleTreeResult {
  if (normalizedIpfsHashes.length === 0) {
    throw new Error('Cannot build a Merkle tree with zero certificates.');
  }

  const leaves = normalizedIpfsHashes.map((cid) => hashCertificateLeaf(cid));
  const layers: string[][] = [leaves];

  while (layers[layers.length - 1].length > 1) {
    const current = layers[layers.length - 1];
    const next: string[] = [];

    for (let i = 0; i < current.length; i += 2) {
      const left = current[i];
      const right = i + 1 < current.length ? current[i + 1] : current[i];
      next.push(hashPair(left, right));
    }

    layers.push(next);
  }

  const root = layers[layers.length - 1][0];
  const proofs: Record<string, string[]> = {};

  normalizedIpfsHashes.forEach((cid, leafIndex) => {
    const proof: string[] = [];
    let idx = leafIndex;

    for (let level = 0; level < layers.length - 1; level += 1) {
      const layer = layers[level];
      const isRightNode = idx % 2 === 1;
      const siblingIndex = isRightNode ? idx - 1 : idx + 1;
      const sibling = siblingIndex < layer.length ? layer[siblingIndex] : layer[idx];
      proof.push(sibling);
      idx = Math.floor(idx / 2);
    }

    proofs[cid] = proof;
  });

  return { root, leaves, proofs };
}

/**
 * Off-chain Merkle proof verification matching CertVault.verifyBatchProof.
 */
export function verifyCertificateMerkleProof(
  normalizedIpfsHash: string,
  proof: string[],
  root: string
): boolean {
  let computed = hashCertificateLeaf(normalizedIpfsHash);
  for (const sibling of proof) {
    computed = hashPair(computed, sibling);
  }
  return computed.toLowerCase() === root.toLowerCase();
}
