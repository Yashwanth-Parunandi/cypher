import { CertificateTemplate } from '@/components/templates/TemplateSelector';

export interface CertificateData {
  firstName: string;
  lastName: string;
  organization: string;
  certifiedFor: string;
  college?: string;
  department?: string;
  universityOrderNumber?: string;
  universityOrderDate?: string;
  assignedDate: string;
  duration?: string;
  recipientEmail: string;
  templateType?: CertificateTemplate;
}

export interface Certificate extends CertificateData {
  id: string;
  ipfsHash: string;
  ipfsUri?: string;
  pdfIpfsHash?: string;
  pdfIpfsUri?: string;
  pdfSha256?: string;
  plaintextSha256?: string;
  encrypted?: boolean;
  encryptionAlg?: 'AES-256-GCM';
  encryptionKey?: string;
  merkleRoot?: string;
  merkleProof?: string[];
  batchId?: string;
  batchIpfsCid?: string;
  duplicateKey?: string;
  certificateIdOnChain?: string;
  issuedBy: string;
  issuedByEmail?: string;
  issuerName?: string;
  issuedOn: string;
  expiresOn?: string;
  blockchainValid?: boolean;
  onChainError?: string;
  legacySource?: string;
  txHash?: string;
  ipfsCid?: string;
  revoked?: boolean;
  revokedAt?: string;
}
