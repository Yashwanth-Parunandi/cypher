import { ethers } from 'ethers';
import { Certificate, CertificateData } from '../types/certificate';
import { User } from '../types/user';
import { uploadToPinata, uploadFileToPinata, getFromIPFS } from './ipfsService';
import { normalizeIPFSHash } from '@/lib/ipfs';
import { cachePinnedPdfBlob, getCertificatePdfFilename } from '@/utils/downloadUtils';
import { 
  issueCertificateOnChain, 
  validateCertificateOnChain,
  getCertificateFromChain,
  revokeCertificateOnChain,
  isCertificateDuplicateOnChain,
  issueBatchMerkleRootOnChain,
  verifyBatchProofOnChain
} from './transactionService';
import {
  computeBlobSha256,
  computeCompositeDuplicateKey,
  decryptJsonAES256GCM,
  encryptJsonAES256GCM,
  isEncryptedEnvelope,
} from '@/lib/crypto';
import {
  buildCertificateMerkleTree,
  verifyCertificateMerkleProof,
} from '@/lib/merkle';
import { db } from '../config/firebase';
import { 
  collection, 
  getDocs, 
  query, 
  where, 
  doc, 
  getDoc, 
  setDoc, 
  arrayUnion, 
  type DocumentData 
} from 'firebase/firestore';
import { v4 as uuidv4 } from 'uuid';

const CERTIFICATES_COLLECTION = 'certificates';
const USERS_COLLECTION = 'users';
const CERTIFICATE_OWNER_FIELDS = ['issuedBy', 'issuerId', 'creatorId', 'ownerId', 'userId'] as const;
const CERTIFICATE_LOOKUP_TIMEOUT_MS = 5_000;
const CERTIFICATE_PERSIST_TIMEOUT_MS = 10_000;
const LOCAL_CERT_CACHE_KEY = 'cypher_certificates_cache_v1';

function readLocalCertificateCache(): FirestoreCertificateRecord[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(LOCAL_CERT_CACHE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function writeLocalCertificateCache(certificate: FirestoreCertificateRecord): void {
  if (typeof window === 'undefined') return;
  try {
    const existing = readLocalCertificateCache();
    const filtered = existing.filter(
      (item) => item.id !== certificate.id && (!certificate.ipfsHash || item.ipfsHash !== certificate.ipfsHash)
    );
    filtered.unshift(certificate);
    window.localStorage.setItem(LOCAL_CERT_CACHE_KEY, JSON.stringify(filtered.slice(0, 200)));
  } catch {
    // Ignore storage quota errors
  }
}

async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  timeoutMessage = 'Certificate metadata lookup timed out.'
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

type FirestoreCertificateRecord = Certificate & {
  blockchainValid?: boolean;
  legacySource?: string;
  ipfsCid?: string;
  ipfsUri?: string;
  revoked?: boolean;
  revokedAt?: string;
};

function safeString(value: unknown, fallback = ''): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value === null || typeof value === 'undefined') {
    return fallback;
  }
  return String(value);
}

function toIsoString(value: unknown, fallback: string): string {
  if (typeof value === 'string') {
    return value;
  }
  if (value instanceof Date) {
    return value.toISOString();
  }
  if (value && typeof value === 'object' && typeof (value as { toDate?: () => Date }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  return fallback;
}

function normalizeCertificateRecord(data: DocumentData, fallbackId: string): FirestoreCertificateRecord {
  const ipfsSource = data.ipfsHash ?? data.ipfsCid ?? data.cid ?? data.ipfsUri ?? data.ipfs;
  const normalizedHash = typeof ipfsSource === 'string' && ipfsSource.trim().length > 0
    ? normalizeIPFSHash(ipfsSource)
    : null;

  const issuedOn = toIsoString(data.issuedOn ?? data.createdAt, new Date().toISOString());
  const assignedDate = toIsoString(data.assignedDate ?? data.issuedOn ?? issuedOn, issuedOn);

  const pdfIpfsSource = data.pdfIpfsHash ?? data.pdfCid ?? data.pdfIpfsUri;
  const normalizedPdfHash = typeof pdfIpfsSource === 'string' && pdfIpfsSource.trim().length > 0
    ? normalizeIPFSHash(pdfIpfsSource)
    : null;

  return {
    id: safeString(data.id ?? fallbackId, fallbackId),
    firstName: safeString(data.firstName),
    lastName: safeString(data.lastName),
    organization: safeString(data.organization),
    certifiedFor: safeString(data.certifiedFor),
    college: data.college ? safeString(data.college) : undefined,
    department: data.department ? safeString(data.department) : undefined,
    universityOrderNumber: data.universityOrderNumber ? safeString(data.universityOrderNumber) : undefined,
    universityOrderDate: data.universityOrderDate ? safeString(data.universityOrderDate) : undefined,
    assignedDate,
    duration: typeof data.duration === 'undefined' ? undefined : safeString(data.duration),
    recipientEmail: safeString(data.recipientEmail ?? data.email).trim().toLowerCase(),
    templateType: data.templateType || 'classic',
    ipfsHash: normalizedHash?.raw ?? safeString(data.ipfsHash ?? ipfsSource),
    pdfIpfsHash: normalizedPdfHash?.raw,
    pdfIpfsUri: normalizedPdfHash?.prefixed,
    pdfSha256: data.pdfSha256 ? safeString(data.pdfSha256) : undefined,
    plaintextSha256: data.plaintextSha256 ? safeString(data.plaintextSha256) : undefined,
    encrypted: typeof data.encrypted === 'boolean' ? data.encrypted : undefined,
    encryptionAlg: data.encryptionAlg === 'AES-256-GCM' ? 'AES-256-GCM' : undefined,
    encryptionKey: data.encryptionKey ? safeString(data.encryptionKey) : undefined,
    merkleRoot: data.merkleRoot ? safeString(data.merkleRoot) : undefined,
    merkleProof: Array.isArray(data.merkleProof) ? data.merkleProof.map(String) : undefined,
    batchId: data.batchId ? safeString(data.batchId) : undefined,
    batchIpfsCid: data.batchIpfsCid ? safeString(data.batchIpfsCid) : undefined,
    duplicateKey: data.duplicateKey ? safeString(data.duplicateKey) : undefined,
    certificateIdOnChain: data.certificateIdOnChain
      ? safeString(data.certificateIdOnChain)
      : normalizedHash?.raw
      ? ethers.utils.solidityKeccak256(['string'], [normalizedHash.raw])
      : undefined,
    issuedBy: safeString(data.issuedBy ?? data.issuerId ?? data.ownerId ?? data.creatorId ?? data.userId),
    issuedByEmail: data.issuedByEmail ? safeString(data.issuedByEmail).trim().toLowerCase() : undefined,
    issuerName: data.issuerName ? safeString(data.issuerName) : undefined,
    issuedOn,
    expiresOn: typeof data.expiresOn !== 'undefined' && data.expiresOn ? toIsoString(data.expiresOn, '') : undefined,
    blockchainValid: typeof data.blockchainValid === 'boolean' ? data.blockchainValid : undefined,
    onChainError: data.onChainError ? safeString(data.onChainError) : undefined,
    txHash: data.txHash ? safeString(data.txHash) : undefined,
    revoked: Boolean(data.revoked),
    revokedAt: data.revokedAt ? toIsoString(data.revokedAt, '') : undefined,
    ipfsCid: normalizedHash?.raw,
    ipfsUri: normalizedHash?.prefixed,
    legacySource: safeString(data.legacySource ?? data.source ?? ''),
  };
}

function uniqCertificates(certificates: FirestoreCertificateRecord[]): FirestoreCertificateRecord[] {
  const seen = new Set<string>();

  return certificates.filter((certificate) => {
    const key = `${certificate.id}:${certificate.ipfsHash}`;
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

async function upsertCertificateRecord(certificate: FirestoreCertificateRecord): Promise<void> {
  const { raw } = normalizeIPFSHash(certificate.ipfsHash);
  const normalizedRecord: FirestoreCertificateRecord = {
    ...certificate,
    recipientEmail: certificate.recipientEmail ? certificate.recipientEmail.trim().toLowerCase() : '',
    issuedByEmail: certificate.issuedByEmail ? certificate.issuedByEmail.trim().toLowerCase() : undefined,
    ipfsHash: raw,
    ipfsCid: raw,
    ipfsUri: `ipfs://${raw}`,
  };
  writeLocalCertificateCache(normalizedRecord);

  if (!db) return;
  const certDocRef = doc(db, CERTIFICATES_COLLECTION, certificate.id);

  const sanitized = Object.fromEntries(
    Object.entries({
      ...normalizedRecord,
      updatedAt: new Date().toISOString(),
    }).filter(([, value]) => typeof value !== 'undefined')
  );

  await setDoc(certDocRef, sanitized, { merge: true });
}

async function upsertUserCertificateIndex(currentUser: User, certificateId: string): Promise<void> {
  if (!db) return;
  const userDocRef = doc(db, USERS_COLLECTION, currentUser.id);

  await setDoc(
    userDocRef,
    {
      id: currentUser.id,
      email: currentUser.email,
      fullName: currentUser.fullName,
      userType: currentUser.userType,
      certificates: arrayUnion(certificateId),
      updatedAt: new Date().toISOString(),
    },
    { merge: true }
  );
}

async function fetchCertificatesByOwnerField(userId: string, userEmail?: string): Promise<FirestoreCertificateRecord[]> {
  const normalizedEmail = userEmail ? userEmail.trim().toLowerCase() : '';
  const localMatches = readLocalCertificateCache().filter(
    (c) => c.issuedBy === userId || (normalizedEmail && c.issuedByEmail?.toLowerCase() === normalizedEmail)
  );

  if (!db) return uniqCertificates(localMatches);

  const ownerQueries = [
    ...CERTIFICATE_OWNER_FIELDS.map((field) =>
      query(collection(db, CERTIFICATES_COLLECTION), where(field, '==', userId))
    ),
    ...(normalizedEmail
      ? [
          query(collection(db, CERTIFICATES_COLLECTION), where('issuedByEmail', '==', normalizedEmail)),
          query(collection(db, CERTIFICATES_COLLECTION), where('issuedBy', '==', normalizedEmail)),
        ]
      : []),
  ];

  const queryResults = await Promise.all(
    ownerQueries.map((q, idx) =>
      getDocs(q).then(
        (snapshot) => snapshot,
        (error: unknown) => {
          console.warn(`Certificate owner query #${idx} failed:`, error);
          return null;
        }
      )
    )
  );

  const certificates: FirestoreCertificateRecord[] = [
    ...localMatches,
    ...queryResults.flatMap((snapshot) => {
      if (!snapshot) return [];
      return snapshot.docs.map((certificateDoc) =>
        normalizeCertificateRecord(certificateDoc.data(), certificateDoc.id)
      );
    }),
  ];

  let userSnapshot;
  let userIndexError: unknown;
  try {
    userSnapshot = await getDoc(doc(db, USERS_COLLECTION, userId));
  } catch (error) {
    userIndexError = error;
    console.warn('Could not read the issuer certificate index:', error);
  }

  const certificateIds = userSnapshot?.exists()
    ? userSnapshot.data().certificates
    : undefined;
  let indexedCertificateReadFailed = false;
  if (Array.isArray(certificateIds)) {
    const indexedCertificates = await Promise.all(
      certificateIds
        .filter((certificateId): certificateId is string => typeof certificateId === 'string')
        .map(async (certificateId) => {
          try {
            const certificateSnapshot = await getDoc(
              doc(db, CERTIFICATES_COLLECTION, certificateId)
            );
            return certificateSnapshot.exists()
              ? normalizeCertificateRecord(certificateSnapshot.data(), certificateSnapshot.id)
              : null;
          } catch (error) {
            indexedCertificateReadFailed = true;
            console.warn(`Could not read indexed certificate ${certificateId}:`, error);
            return null;
          }
        })
    );
    certificates.push(...indexedCertificates.filter(
      (certificate): certificate is FirestoreCertificateRecord => certificate !== null
    ));
  }

  // Fallback scan in case legacy records used different casing or unindexed fields
  if (certificates.length === 0) {
    try {
      const allSnap = await getDocs(collection(db, CERTIFICATES_COLLECTION));
      allSnap.docs.forEach((d) => {
        const record = normalizeCertificateRecord(d.data(), d.id);
        const raw = d.data();
        const ownerCandidates = [
          record.issuedBy,
          record.issuedByEmail,
          raw.issuerId,
          raw.creatorId,
          raw.ownerId,
          raw.userId,
        ]
          .filter((v): v is string => typeof v === 'string')
          .map((v) => v.trim().toLowerCase());
        if (
          ownerCandidates.includes(userId.toLowerCase()) ||
          (normalizedEmail && ownerCandidates.includes(normalizedEmail))
        ) {
          certificates.push(record);
        }
      });
    } catch (scanErr) {
      console.warn('Fallback issuer certificate scan failed:', scanErr);
    }
  }

  if (
    certificates.length === 0 &&
    queryResults.every((snapshot) => snapshot === null) &&
    (userIndexError || indexedCertificateReadFailed)
  ) {
    throw new Error('Unable to read issuer certificates from Firestore. Check your access and try again.');
  }

  return uniqCertificates(certificates);
}

/**
 * Hydrates certificates with true on-chain verification state without dropping unverified records.
 */
async function hydrateBlockchainStatus(certificates: FirestoreCertificateRecord[]): Promise<FirestoreCertificateRecord[]> {
  const hydrated = await Promise.all(
    certificates.map(async (certificate) => {
      try {
        if (!certificate.ipfsHash) {
          return { ...certificate, blockchainValid: false };
        }
        const onChainValid = await withTimeout(
          validateCertificateOnChain(certificate.ipfsHash),
          4_000,
          'On-chain status check timed out.'
        );
        return {
          ...certificate,
          blockchainValid: onChainValid,
        };
      } catch {
        return {
          ...certificate,
          blockchainValid: certificate.blockchainValid ?? false,
        };
      }
    })
  );

  return uniqCertificates(hydrated);
}

async function recoverCertificateFromIPFS(
  hash: string,
  encryptionKey?: string
): Promise<{
  certificate?: Certificate;
  encrypted?: boolean;
  needsKey?: boolean;
  integrityVerified?: boolean;
  decryptError?: string;
}> {
  const rawPayload = await getFromIPFS(hash);

  if (!rawPayload || typeof rawPayload !== 'object') {
    return {};
  }

  let metadata: Record<string, any> = rawPayload;
  let encrypted = false;
  let integrityVerified: boolean | undefined;
  let plaintextSha256: string | undefined;

  if (isEncryptedEnvelope(rawPayload)) {
    encrypted = true;
    plaintextSha256 = rawPayload.plaintextSha256;
    if (!encryptionKey) {
      return { encrypted: true, needsKey: true };
    }
    try {
      const decrypted = await decryptJsonAES256GCM<Record<string, any>>(rawPayload, encryptionKey);
      metadata = decrypted.data;
      integrityVerified = decrypted.verifiedSha256 === rawPayload.plaintextSha256;
    } catch (err: any) {
      return {
        encrypted: true,
        needsKey: true,
        integrityVerified: false,
        decryptError: err?.message || 'Failed to decrypt certificate payload.',
      };
    }
  }

  const normalizedHash = metadata.ipfsHash ? normalizeIPFSHash(metadata.ipfsHash).raw : normalizeIPFSHash(hash).raw;

  if (!metadata.firstName || !metadata.lastName || !metadata.certifiedFor || !metadata.organization) {
    return { encrypted, integrityVerified };
  }

  const pdfIpfsHash = metadata.pdfIpfsHash ? normalizeIPFSHash(metadata.pdfIpfsHash).raw : undefined;

  return {
    encrypted,
    integrityVerified,
    certificate: {
      id: metadata.id ?? normalizedHash,
      ipfsHash: normalizedHash,
      pdfIpfsHash,
      pdfIpfsUri: pdfIpfsHash ? `ipfs://${pdfIpfsHash}` : undefined,
      pdfSha256: metadata.pdfSha256,
      plaintextSha256,
      encrypted,
      encryptionAlg: encrypted ? 'AES-256-GCM' : undefined,
      encryptionKey: encrypted ? encryptionKey : undefined,
      certificateIdOnChain: ethers.utils.solidityKeccak256(['string'], [normalizedHash]),
      issuedBy: metadata.issuedBy ?? 'unknown',
      issuedOn: metadata.issuedOn ?? new Date().toISOString(),
      expiresOn: metadata.expiresOn,
      templateType: metadata.templateType ?? 'classic',
      firstName: metadata.firstName,
      lastName: metadata.lastName,
      organization: metadata.organization,
      certifiedFor: metadata.certifiedFor,
      college: metadata.college,
      department: metadata.department,
      universityOrderNumber: metadata.universityOrderNumber,
      universityOrderDate: metadata.universityOrderDate,
      assignedDate: metadata.assignedDate ?? metadata.issuedOn ?? new Date().toISOString(),
      duration: metadata.duration,
      recipientEmail: metadata.recipientEmail ?? '',
      ipfsCid: normalizedHash,
      ipfsUri: `ipfs://${normalizedHash}`,
    } as Certificate,
  };
}

/**
 * Calculate expiration date safely without throwing RangeError.
 */
function calculateExpirationDate(assignedDateStr: string, durationStr?: string): string | undefined {
  if (!durationStr || !durationStr.trim()) return undefined;
  const numYears = Number(durationStr);
  if (isNaN(numYears) || numYears <= 0) return undefined;

  const baseDate = assignedDateStr ? new Date(assignedDateStr) : new Date();
  if (isNaN(baseDate.getTime())) return undefined;

  const expDate = new Date(baseDate);
  expDate.setFullYear(expDate.getFullYear() + numYears);
  return expDate.toISOString();
}

export interface GenerateCertificateOptions {
  generatePdfBlob?: (draftCertificate: Certificate) => Promise<Blob | null>;
  encrypt?: boolean;
}

/**
 * Issue and persist a new certificate.
 */
export const generateCertificate = async (
  data: CertificateData,
  currentUser: User,
  options?: GenerateCertificateOptions
): Promise<Certificate> => {
  if (!currentUser?.id) {
    throw new Error('You must be logged in to generate a certificate.');
  }

  // Strict role check: recipients / students cannot issue certificates
  if (currentUser.userType === 'recipient') {
    throw new Error('Unauthorized: Recipients and students are not permitted to generate certificates. Only Admins and Issuers can issue certificates.');
  }

  const certificateId = uuidv4();
  const assignedDate = data.assignedDate || new Date().toISOString().split('T')[0];
  const expiresOn = calculateExpirationDate(assignedDate, data.duration);
  const issuedOn = new Date().toISOString();

  const college = data.college?.trim() || undefined;
  const department = data.department?.trim() || undefined;
  const universityOrderNumber = data.universityOrderNumber?.trim() || undefined;
  const universityOrderDate = data.universityOrderDate?.trim() || undefined;
  const recipientName = `${data.firstName.trim()} ${data.lastName.trim()}`;
  const duplicateKey = computeCompositeDuplicateKey(recipientName, data.certifiedFor.trim(), universityOrderNumber || '');

  // Pre-check composite duplicate guard on-chain (prevents accidental double issuance even with new UUID)
  const isDuplicate = await isCertificateDuplicateOnChain(
    recipientName,
    data.certifiedFor.trim(),
    universityOrderNumber || ''
  );
  if (isDuplicate) {
    throw new Error(
      `Duplicate certificate blocked: a credential for "${recipientName}" — "${data.certifiedFor.trim()}"${
        universityOrderNumber ? ` (Order: ${universityOrderNumber})` : ''
      } is already recorded on-chain.`
    );
  }

  const certificateMetadata = {
    id: certificateId,
    firstName: data.firstName.trim(),
    lastName: data.lastName.trim(),
    organization: data.organization.trim(),
    certifiedFor: data.certifiedFor.trim(),
    ...(college ? { college } : {}),
    ...(department ? { department } : {}),
    ...(universityOrderNumber ? { universityOrderNumber } : {}),
    ...(universityOrderDate ? { universityOrderDate } : {}),
    assignedDate,
    duration: data.duration,
    recipientEmail: data.recipientEmail.trim().toLowerCase(),
    templateType: data.templateType || 'classic',
    issuedBy: currentUser.id,
    issuedByEmail: currentUser.email?.trim().toLowerCase(),
    issuerName: currentUser.fullName,
    issuedOn,
    expiresOn,
    duplicateKey,
  };

  try {
    // 1. Encrypt JSON metadata with AES-256-GCM + SHA-256 integrity hash (default ON)
    const shouldEncrypt = options?.encrypt !== false;
    let payloadToPin: unknown = certificateMetadata;
    let encryptionKey: string | undefined;
    let plaintextSha256: string | undefined;

    if (shouldEncrypt) {
      const encryptedResult = await encryptJsonAES256GCM(certificateMetadata);
      payloadToPin = encryptedResult.envelope;
      encryptionKey = encryptedResult.keyBase64Url;
      plaintextSha256 = encryptedResult.envelope.plaintextSha256;
    }

    // Upload JSON (encrypted envelope or plaintext) to IPFS
    const uploadedIpfsHash = await uploadToPinata(payloadToPin);
    if (!uploadedIpfsHash) {
      throw new Error('Failed to upload certificate metadata to IPFS. Please verify your connection or Pinata credentials.');
    }

    const { raw: rawCid, prefixed: prefixedCid } = normalizeIPFSHash(uploadedIpfsHash);
    const certificateIdOnChain = ethers.utils.solidityKeccak256(['string'], [rawCid]);

    // 2. Render, SHA-256 byte-hash, & upload the generated PDF (with embedded QR code) to IPFS
    let pdfIpfsHash: string | undefined;
    let pdfIpfsUri: string | undefined;
    let pdfSha256: string | undefined;
    if (options?.generatePdfBlob) {
      try {
        const draftCert: Certificate = {
          ...data,
          college,
          department,
          universityOrderNumber,
          universityOrderDate,
          id: certificateId,
          ipfsHash: rawCid,
          ipfsCid: rawCid,
          ipfsUri: prefixedCid,
          plaintextSha256,
          encrypted: shouldEncrypt,
          encryptionAlg: shouldEncrypt ? 'AES-256-GCM' : undefined,
          encryptionKey,
          duplicateKey,
          certificateIdOnChain,
          issuedBy: currentUser.id,
          issuedOn,
          expiresOn,
          templateType: data.templateType || 'classic',
          assignedDate,
        };
        const pdfBlob = await options.generatePdfBlob(draftCert);
        if (pdfBlob) {
          pdfSha256 = await computeBlobSha256(pdfBlob);
          const uploadedPdfCid = await uploadFileToPinata(pdfBlob, getCertificatePdfFilename(draftCert));
          if (uploadedPdfCid) {
            const normalizedPdf = normalizeIPFSHash(uploadedPdfCid);
            pdfIpfsHash = normalizedPdf.raw;
            pdfIpfsUri = normalizedPdf.prefixed;
            await cachePinnedPdfBlob(pdfIpfsHash, pdfBlob);
          }
        }
      } catch (pdfUploadErr) {
        console.warn('Could not upload generated certificate PDF to IPFS; continuing with metadata CID:', pdfUploadErr);
      }
    }

    // 3. Issue on Blockchain (Smart Contract)
    let blockchainTxHash = '';
    let blockchainSuccess = false;
    let onChainError: string | undefined;

    try {
      blockchainTxHash = await issueCertificateOnChain(recipientName, data.certifiedFor.trim(), rawCid, {
        academicDetails: {
          college,
          department,
          universityOrderNumber,
          universityOrderDate,
          pdfIpfsHash,
        },
      });
      blockchainSuccess = true;
    } catch (blockchainError: any) {
      console.error('Blockchain certificate issuance failed:', blockchainError);
      onChainError = blockchainError?.message || 'Smart contract rejected transaction';
      blockchainSuccess = false;
    }

    // 4. Construct Certificate entity (persisted even if on-chain minting is pending/unverified)
    const certificate: Certificate = {
      ...data,
      recipientEmail: data.recipientEmail.trim().toLowerCase(),
      college,
      department,
      universityOrderNumber,
      universityOrderDate,
      id: certificateId,
      ipfsHash: rawCid,
      pdfIpfsHash,
      pdfIpfsUri,
      pdfSha256,
      plaintextSha256,
      encrypted: shouldEncrypt,
      encryptionAlg: shouldEncrypt ? 'AES-256-GCM' : undefined,
      encryptionKey,
      duplicateKey,
      certificateIdOnChain,
      issuedBy: currentUser.id,
      issuedByEmail: currentUser.email?.trim().toLowerCase(),
      issuerName: currentUser.fullName,
      issuedOn,
      expiresOn,
      templateType: data.templateType || 'classic',
      ipfsCid: rawCid,
      ipfsUri: prefixedCid,
      blockchainValid: blockchainSuccess,
      ...(onChainError ? { onChainError } : {}),
      ...(blockchainTxHash ? { txHash: blockchainTxHash } : {}),
      revoked: false,
      assignedDate,
    };

    // 5. Save to local cache & Firestore catalog
    writeLocalCertificateCache(certificate as FirestoreCertificateRecord);
    if (db) {
      try {
        await withTimeout(
          upsertCertificateRecord(certificate as FirestoreCertificateRecord),
          CERTIFICATE_PERSIST_TIMEOUT_MS,
          'Saving the certificate record timed out.'
        );
        await withTimeout(
          upsertUserCertificateIndex(currentUser, certificateId),
          CERTIFICATE_PERSIST_TIMEOUT_MS,
          'Updating the user certificate index timed out.'
        );
      } catch (dbError) {
        console.warn('Certificate recorded on chain/IPFS but Firestore index update had an issue:', dbError);
      }
    }

    return certificate;
  } catch (error: any) {
    console.error('Error in generateCertificate:', error);
    if (error.code === 'permission-denied') {
      throw new Error('You do not have permission to perform this action. Please sign in again.');
    }
    throw error;
  }
};

/**
 * Validate a certificate by IPFS hash across blockchain, DB, and IPFS.
 */
export const validateCertificate = async (
  hash: string,
  options?: { encryptionKey?: string }
): Promise<{
  isValid: boolean;
  certificate?: Certificate;
  message: string;
  blockchainValid: boolean;
  isRevoked: boolean;
  revokedAt?: string;
  encrypted?: boolean;
  needsKey?: boolean;
  integrityVerified?: boolean;
  merkleVerified?: boolean;
}> => {
  const { raw: normalized } = normalizeIPFSHash(hash);

  // Parallelize on‑chain validation and DB/IPFS lookup
  const onChainPromise = (async () => {
    try {
      const details = await getCertificateFromChain(normalized);
      return { valid: !details.isRevoked, details };
    } catch {
      return { valid: false, details: {} };
    }
  })();

  const dbPromise = (async () => {
    let cert: Certificate | undefined;
    try {
      cert = await withTimeout(getCertificateByHash(normalized), CERTIFICATE_LOOKUP_TIMEOUT_MS);
    } catch (error) {
      console.warn('Certificate database lookup did not complete; checking IPFS:', error);
    }

    let encrypted: boolean | undefined = cert?.encrypted;
    let needsKey = false;
    let integrityVerified: boolean | undefined;
    let decryptError: string | undefined;

    if (!cert) {
      const recovered = await recoverCertificateFromIPFS(normalized, options?.encryptionKey);
      cert = recovered.certificate;
      encrypted = recovered.encrypted;
      needsKey = Boolean(recovered.needsKey);
      integrityVerified = recovered.integrityVerified;
      decryptError = recovered.decryptError;
      if (cert && db) {
        void upsertCertificateRecord(cert as FirestoreCertificateRecord).catch((error) => {
          console.warn('Could not cache recovered certificate metadata in Firestore:', error);
        });
      }
    } else if (cert.encrypted && (options?.encryptionKey || cert.encryptionKey)) {
      // Verify live encrypted IPFS envelope SHA-256 integrity when key is available
      try {
        const keyToUse = options?.encryptionKey || cert.encryptionKey;
        const recovered = await recoverCertificateFromIPFS(normalized, keyToUse);
        if (typeof recovered.integrityVerified === 'boolean') {
          integrityVerified = recovered.integrityVerified;
        }
        if (recovered.decryptError) {
          decryptError = recovered.decryptError;
        }
      } catch {
        // Keep DB record if IPFS gateway is slow
      }
    }
    return { cert, encrypted, needsKey, integrityVerified, decryptError };
  })();

  const [
    { valid: initialOnChainValid, details: chainDetails },
    { cert: loadedCertificate, encrypted, needsKey, integrityVerified, decryptError },
  ] = await Promise.all([onChainPromise, dbPromise]);

  let onChainValid = initialOnChainValid;
  let merkleVerified: boolean | undefined;

  // If issued via Merkle Tree Batching, verify Merkle inclusion proof on-chain (or off-chain fallback)
  if (
    !onChainValid &&
    loadedCertificate?.merkleRoot &&
    Array.isArray(loadedCertificate.merkleProof) &&
    loadedCertificate.merkleProof.length > 0
  ) {
    const offChainProofOk = verifyCertificateMerkleProof(
      normalized,
      loadedCertificate.merkleProof,
      loadedCertificate.merkleRoot
    );
    const onChainProofOk = await verifyBatchProofOnChain(
      loadedCertificate.merkleRoot,
      normalized,
      loadedCertificate.merkleProof
    );
    merkleVerified = onChainProofOk || offChainProofOk;
    if (onChainProofOk) {
      onChainValid = true;
    }
  }

  const certificate: Certificate | undefined = loadedCertificate
    ? {
        ...loadedCertificate,
        college: loadedCertificate.college || chainDetails?.college,
        department: loadedCertificate.department || chainDetails?.department,
        universityOrderNumber: loadedCertificate.universityOrderNumber || chainDetails?.universityOrderNumber,
        universityOrderDate: loadedCertificate.universityOrderDate || chainDetails?.universityOrderDate,
        pdfIpfsHash: loadedCertificate.pdfIpfsHash || chainDetails?.pdfIpfsHash,
        pdfIpfsUri:
          loadedCertificate.pdfIpfsUri ||
          (chainDetails?.pdfIpfsHash ? `ipfs://${chainDetails.pdfIpfsHash}` : undefined),
        certificateIdOnChain:
          loadedCertificate.certificateIdOnChain ||
          chainDetails?.certificateIdOnChain ||
          ethers.utils.solidityKeccak256(['string'], [normalized]),
      }
    : undefined;

  // Determine revocation state from on‑chain details or DB flag
  let isRevoked = false;
  let revokedAt: string | undefined;
  if (chainDetails && chainDetails.isRevoked) {
    isRevoked = true;
    revokedAt = chainDetails.revokedAt;
  } else if (certificate?.revoked) {
    isRevoked = true;
    revokedAt = certificate.revokedAt;
  }

  if (!certificate) {
    if (encrypted && needsKey) {
      return {
        isValid: false,
        blockchainValid: onChainValid,
        isRevoked: false,
        encrypted: true,
        needsKey: true,
        integrityVerified: false,
        message:
          decryptError ||
          'This certificate is encrypted with AES-256-GCM. Please provide its decryption key (or scan the full QR code URL containing #key=...).',
      };
    }
    return {
      isValid: false,
      blockchainValid: false,
      isRevoked: false,
      message: 'Certificate metadata could not be found on IPFS or in database.',
    };
  }

  const isExpired = certificate.expiresOn && new Date(certificate.expiresOn) < new Date();

  if (isRevoked) {
    return {
      isValid: false,
      certificate,
      blockchainValid: false,
      isRevoked: true,
      revokedAt,
      encrypted,
      integrityVerified,
      merkleVerified,
      message: 'This certificate has been revoked by the issuing authority.',
    };
  }

  if (isExpired) {
    return {
      isValid: false,
      certificate,
      blockchainValid: onChainValid,
      isRevoked: false,
      encrypted,
      integrityVerified,
      merkleVerified,
      message: 'Certificate was found and verified, but has expired.',
    };
  }

  return {
    isValid: onChainValid,
    certificate,
    blockchainValid: onChainValid,
    isRevoked: false,
    encrypted,
    integrityVerified,
    merkleVerified,
    message: onChainValid
      ? merkleVerified
        ? 'Certificate verified via Merkle batch proof anchored on Ethereum.'
        : 'Certificate successfully verified on the blockchain.'
      : 'Certificate metadata exists, but was NOT found or verified on the blockchain.',
  };
};

/**
 * Revoke an issued certificate.
 */
export const revokeCertificate = async (
  certId: string,
  ipfsHash: string,
  currentUser: User
): Promise<{ success: boolean; txHash?: string }> => {
  if (currentUser.userType !== 'admin' && currentUser.userType !== 'issuer') {
    throw new Error('Only admins or issuers can revoke certificates.');
  }

  // 1. Revoke on Blockchain
  const txHash = await revokeCertificateOnChain(ipfsHash);

  // 2. Update Firestore
  if (db) {
    const certDocRef = doc(db, CERTIFICATES_COLLECTION, certId);
    await setDoc(
      certDocRef,
      {
        revoked: true,
        revokedAt: new Date().toISOString(),
        blockchainValid: false,
        revokedBy: currentUser.id,
      },
      { merge: true }
    );
  }

  return { success: true, txHash };
};

/**
 * Get certificates received by a user (recipient matching user's email, case-insensitive).
 */
export const getReceivedCertificates = async (recipientEmail: string): Promise<Certificate[]> => {
  if (!recipientEmail || !recipientEmail.trim()) return [];
  const trimmedEmail = recipientEmail.trim();
  const normalizedEmail = trimmedEmail.toLowerCase();

  const localMatches = readLocalCertificateCache().filter(
    (c) => (c.recipientEmail || '').trim().toLowerCase() === normalizedEmail
  );

  if (!db) {
    return (await hydrateBlockchainStatus(uniqCertificates(localMatches))).sort(
      (a, b) => new Date(b.issuedOn).getTime() - new Date(a.issuedOn).getTime()
    );
  }

  try {
    const emailQueries = [
      query(collection(db, CERTIFICATES_COLLECTION), where('recipientEmail', '==', normalizedEmail)),
      ...(trimmedEmail !== normalizedEmail
        ? [query(collection(db, CERTIFICATES_COLLECTION), where('recipientEmail', '==', trimmedEmail))]
        : []),
    ];

    const snapshots = await Promise.all(
      emailQueries.map((q) =>
        getDocs(q).then(
          (snap) => snap,
          (err) => {
            console.warn('Recipient email query failed:', err);
            return null;
          }
        )
      )
    );

    const certs: FirestoreCertificateRecord[] = [
      ...localMatches,
      ...snapshots.flatMap((snap) =>
        snap ? snap.docs.map((d) => normalizeCertificateRecord(d.data(), d.id)) : []
      ),
    ];

    // Fallback scan for legacy/mixed-case recipientEmail or email fields
    if (certs.length === 0) {
      try {
        const allSnap = await getDocs(collection(db, CERTIFICATES_COLLECTION));
        allSnap.docs.forEach((d) => {
          const data = d.data();
          const candidate = safeString(data.recipientEmail ?? data.email).trim().toLowerCase();
          if (candidate === normalizedEmail) {
            certs.push(normalizeCertificateRecord(data, d.id));
          }
        });
      } catch (scanErr) {
        console.warn('Fallback recipient certificate scan failed:', scanErr);
      }
    }

    const hydrated = await hydrateBlockchainStatus(uniqCertificates(certs));
    return hydrated.sort((a, b) => new Date(b.issuedOn).getTime() - new Date(a.issuedOn).getTime());
  } catch (err) {
    console.warn('Error fetching received certificates:', err);
    return localMatches;
  }
};

/**
 * Get all certificates created or owned by a user (including unverified/pending certificates).
 */
export const getUserCertificates = async (userId: string, userEmail?: string): Promise<Certificate[]> => {
  try {
    const ownedCertificates = await fetchCertificatesByOwnerField(userId, userEmail);
    const withBlockchainStatus = await hydrateBlockchainStatus(ownedCertificates);

    return withBlockchainStatus.sort((left, right) => {
      const leftDate = new Date(left.issuedOn).getTime();
      const rightDate = new Date(right.issuedOn).getTime();
      return rightDate - leftDate;
    });
  } catch (error: any) {
    console.error('Error getting user certificates:', error);
    throw new Error(
      error instanceof Error
        ? error.message
        : 'Failed to load certificates. Please check your connection and try again.'
    );
  }
};

/**
 * Get all certificates in the system (for Admins).
 */
export const getAllCertificates = async (): Promise<Certificate[]> => {
  const localAll = readLocalCertificateCache();
  if (!db) {
    return (await hydrateBlockchainStatus(uniqCertificates(localAll))).sort(
      (a, b) => new Date(b.issuedOn).getTime() - new Date(a.issuedOn).getTime()
    );
  }
  try {
    const querySnapshot = await getDocs(collection(db, CERTIFICATES_COLLECTION));
    const all = uniqCertificates([
      ...localAll,
      ...querySnapshot.docs.map((d) => normalizeCertificateRecord(d.data(), d.id)),
    ]);
    const hydrated = await hydrateBlockchainStatus(all);
    return hydrated.sort((a, b) => new Date(b.issuedOn).getTime() - new Date(a.issuedOn).getTime());
  } catch (error) {
    console.error('Error getting all certificates:', error);
    return localAll;
  }
};

export const getCertificateById = async (id: string): Promise<Certificate | undefined> => {
  const localMatch = readLocalCertificateCache().find((c) => c.id === id || c.ipfsHash === id);
  if (!db) return localMatch;
  try {
    const directDoc = await getDoc(doc(db, CERTIFICATES_COLLECTION, id));
    if (directDoc.exists()) {
      return normalizeCertificateRecord(directDoc.data(), directDoc.id);
    }

    const q = query(collection(db, CERTIFICATES_COLLECTION), where('id', '==', id));
    const querySnapshot = await getDocs(q);
    if (querySnapshot.docs[0]) {
      return normalizeCertificateRecord(querySnapshot.docs[0].data(), querySnapshot.docs[0].id);
    }

    // Also allow lookup by IPFS hash if an IPFS CID was passed as the route param
    const byHash = await getCertificateByHash(id);
    return byHash || localMatch;
  } catch (error) {
    console.error('Error getting certificate by ID:', error);
    return localMatch;
  }
};

export const getCertificateByHash = async (hash: string): Promise<Certificate | undefined> => {
  const { raw } = normalizeIPFSHash(hash);
  const localMatch = readLocalCertificateCache().find((c) => c.ipfsHash === raw);
  if (!db) return localMatch;
  try {
    const q = query(collection(db, CERTIFICATES_COLLECTION), where('ipfsHash', '==', raw));
    const querySnapshot = await getDocs(q);
    if (querySnapshot.docs.length > 0) {
      return normalizeCertificateRecord(querySnapshot.docs[0].data(), querySnapshot.docs[0].id);
    }
    return localMatch;
  } catch (error) {
    console.error('Error getting certificate by hash:', error);
    return localMatch;
  }
};

/**
 * Look up a certificate by the exact SHA-256 byte-hash of its generated PDF.
 * Powers drag-and-drop PDF-only verification.
 */
export const findCertificateByPdfSha256 = async (pdfSha256: string): Promise<Certificate | undefined> => {
  const normalizedDigest = pdfSha256.trim().toLowerCase();
  const localMatch = readLocalCertificateCache().find(
    (c) => c.pdfSha256?.toLowerCase() === normalizedDigest
  );
  if (!db) return localMatch;
  try {
    const q = query(collection(db, CERTIFICATES_COLLECTION), where('pdfSha256', '==', normalizedDigest));
    const querySnapshot = await getDocs(q);
    if (querySnapshot.docs.length > 0) {
      return normalizeCertificateRecord(querySnapshot.docs[0].data(), querySnapshot.docs[0].id);
    }
    return localMatch;
  } catch (error) {
    console.error('Error finding certificate by PDF SHA-256:', error);
    return localMatch;
  }
};

export interface BulkBatchResult {
  batchId: string;
  merkleRoot: string;
  batchIpfsCid: string;
  txHash?: string;
  blockchainValid: boolean;
  onChainError?: string;
  certificates: Certificate[];
}

/**
 * Issue a CSV/Excel cohort of certificates in a single Merkle-root transaction.
 * Pins each certificate (AES-256-GCM encrypted by default) to IPFS in small batches,
 * builds a sorted-pair Keccak-256 Merkle tree, pins the batch manifest, and anchors
 * the single 32-byte root on CertVault.sol.
 */
export const issueBulkCertificatesBatch = async (
  rows: CertificateData[],
  currentUser: User,
  options?: {
    encrypt?: boolean;
    onProgress?: (completed: number, total: number, status: string) => void;
  }
): Promise<BulkBatchResult> => {
  if (!currentUser?.id || currentUser.userType === 'recipient') {
    throw new Error('Only authorized Issuers and Admins can run bulk certificate issuance.');
  }
  if (!rows.length) {
    throw new Error('No valid certificate rows provided.');
  }

  const shouldEncrypt = options?.encrypt !== false;
  const batchId = `batch-${uuidv4().slice(0, 8)}`;
  const prepared: Array<{
    cert: Certificate;
    rawCid: string;
  }> = [];

  const concurrency = 3;
  let completed = 0;

  for (let i = 0; i < rows.length; i += concurrency) {
    const slice = rows.slice(i, i + concurrency);
    const results = await Promise.all(
      slice.map(async (row) => {
        const certificateId = uuidv4();
        const assignedDate = row.assignedDate || new Date().toISOString().split('T')[0];
        const expiresOn = calculateExpirationDate(assignedDate, row.duration);
        const issuedOn = new Date().toISOString();
        const recipientName = `${row.firstName.trim()} ${row.lastName.trim()}`;
        const college = row.college?.trim() || undefined;
        const department = row.department?.trim() || undefined;
        const universityOrderNumber = row.universityOrderNumber?.trim() || undefined;
        const universityOrderDate = row.universityOrderDate?.trim() || undefined;
        const duplicateKey = computeCompositeDuplicateKey(
          recipientName,
          row.certifiedFor.trim(),
          universityOrderNumber || ''
        );

        const metadata = {
          id: certificateId,
          firstName: row.firstName.trim(),
          lastName: row.lastName.trim(),
          organization: row.organization.trim(),
          certifiedFor: row.certifiedFor.trim(),
          ...(college ? { college } : {}),
          ...(department ? { department } : {}),
          ...(universityOrderNumber ? { universityOrderNumber } : {}),
          ...(universityOrderDate ? { universityOrderDate } : {}),
          assignedDate,
          duration: row.duration,
          recipientEmail: row.recipientEmail.trim().toLowerCase(),
          templateType: row.templateType || 'classic',
          issuedBy: currentUser.id,
          issuedByEmail: currentUser.email?.trim().toLowerCase(),
          issuerName: currentUser.fullName,
          issuedOn,
          expiresOn,
          batchId,
          duplicateKey,
        };

        let payloadToPin: unknown = metadata;
        let encryptionKey: string | undefined;
        let plaintextSha256: string | undefined;

        if (shouldEncrypt) {
          const encrypted = await encryptJsonAES256GCM(metadata);
          payloadToPin = encrypted.envelope;
          encryptionKey = encrypted.keyBase64Url;
          plaintextSha256 = encrypted.envelope.plaintextSha256;
        }

        const uploadedHash = await uploadToPinata(payloadToPin);
        if (!uploadedHash) {
          throw new Error(`IPFS upload failed for ${recipientName}.`);
        }

        const { raw: rawCid, prefixed: prefixedCid } = normalizeIPFSHash(uploadedHash);
        const cert: Certificate = {
          ...row,
          recipientEmail: row.recipientEmail.trim().toLowerCase(),
          college,
          department,
          universityOrderNumber,
          universityOrderDate,
          id: certificateId,
          ipfsHash: rawCid,
          ipfsCid: rawCid,
          ipfsUri: prefixedCid,
          plaintextSha256,
          encrypted: shouldEncrypt,
          encryptionAlg: shouldEncrypt ? 'AES-256-GCM' : undefined,
          encryptionKey,
          duplicateKey,
          batchId,
          certificateIdOnChain: ethers.utils.solidityKeccak256(['string'], [rawCid]),
          issuedBy: currentUser.id,
          issuedByEmail: currentUser.email?.trim().toLowerCase(),
          issuerName: currentUser.fullName,
          issuedOn,
          expiresOn,
          templateType: row.templateType || 'classic',
          assignedDate,
          revoked: false,
        };

        return { cert, rawCid };
      })
    );

    prepared.push(...results);
    completed += slice.length;
    options?.onProgress?.(completed, rows.length, `Pinned ${completed}/${rows.length} certificates to IPFS...`);
  }

  options?.onProgress?.(rows.length, rows.length, 'Computing Merkle tree & pinning batch manifest...');
  const cids = prepared.map((p) => p.rawCid);
  const tree = buildCertificateMerkleTree(cids);

  const manifestPayload = {
    batchId,
    merkleRoot: tree.root,
    count: prepared.length,
    issuedBy: currentUser.id,
    issuedOn: new Date().toISOString(),
    cids,
  };
  const batchIpfsCid = (await uploadToPinata(manifestPayload)) || '';

  options?.onProgress?.(rows.length, rows.length, 'Waiting for single MetaMask confirmation for Merkle root...');
  let txHash: string | undefined;
  let blockchainValid = false;
  let onChainError: string | undefined;

  try {
    txHash = await issueBatchMerkleRootOnChain(tree.root, batchIpfsCid, prepared.length);
    blockchainValid = true;
  } catch (err: any) {
    onChainError = err?.message || 'Merkle batch anchoring transaction failed.';
  }

  const finalCertificates: Certificate[] = prepared.map(({ cert, rawCid }) => ({
    ...cert,
    merkleRoot: tree.root,
    merkleProof: tree.proofs[rawCid],
    batchIpfsCid,
    txHash,
    blockchainValid,
    ...(onChainError ? { onChainError } : {}),
  }));

  options?.onProgress?.(rows.length, rows.length, 'Saving batch records to catalog...');
  for (const cert of finalCertificates) {
    writeLocalCertificateCache(cert as FirestoreCertificateRecord);
    if (db) {
      try {
        await upsertCertificateRecord(cert as FirestoreCertificateRecord);
        await upsertUserCertificateIndex(currentUser, cert.id);
      } catch (dbErr) {
        console.warn('Could not persist batch cert to Firestore:', dbErr);
      }
    }
  }

  return {
    batchId,
    merkleRoot: tree.root,
    batchIpfsCid,
    txHash,
    blockchainValid,
    onChainError,
    certificates: finalCertificates,
  };
};
