import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import Layout from '@/components/Layout';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { useToast } from '@/hooks/use-toast';
import { findCertificateByPdfSha256, validateCertificate } from '@/services/certificateService';
import { Certificate } from '@/types/certificate';
import CertificatePreview from '@/components/CertificatePreview';
import QRScannerModal from '@/components/QRScannerModal';
import { computeBlobSha256 } from '@/lib/crypto';
import {
  Search,
  ShieldCheck,
  ShieldAlert,
  ExternalLink,
  AlertTriangle,
  Camera,
  Upload,
  FileText,
  Lock,
  CheckCircle2,
  XCircle,
  GitBranch,
  FileCheck2,
} from 'lucide-react';
import { getIPFSGatewayUrl } from '@/lib/ipfs';

const ValidateCertificate = () => {
  const { toast } = useToast();
  const [searchParams] = useSearchParams();
  const [hash, setHash] = useState('');
  const [decryptionKey, setDecryptionKey] = useState('');
  const [isValidating, setIsValidating] = useState(false);
  const [certificate, setCertificate] = useState<Certificate | null>(null);
  const [scannerOpen, setScannerOpen] = useState(false);
  const [scannerMode, setScannerMode] = useState<'camera' | 'upload'>('camera');
  const [isDraggingPdf, setIsDraggingPdf] = useState(false);
  const [isCheckingPdf, setIsCheckingPdf] = useState(false);
  const [pdfHashCheck, setPdfHashCheck] = useState<{
    fileName: string;
    computedSha256: string;
    expectedSha256?: string;
    matched: boolean;
    message: string;
  } | null>(null);
  const pdfInputRef = useRef<HTMLInputElement | null>(null);
  const [validationResult, setValidationResult] = useState<{
    isValid: boolean;
    message: string;
    blockchainValid: boolean;
    isRevoked: boolean;
    revokedAt?: string;
    encrypted?: boolean;
    needsKey?: boolean;
    integrityVerified?: boolean;
    merkleVerified?: boolean;
  } | null>(null);

  const queryHash = searchParams.get('hash') || searchParams.get('cid');

  const executeValidation = useCallback(async (targetHash: string, overrideKey?: string) => {
    if (!targetHash.trim()) {
      toast({
        title: 'Input Required',
        description: 'Please provide a valid IPFS CID or certificate hash.',
        variant: 'destructive',
      });
      return;
    }

    try {
      setIsValidating(true);
      setValidationResult(null);
      setCertificate(null);

      const effectiveKey = (overrideKey ?? decryptionKey).trim() || undefined;
      const result = await validateCertificate(targetHash.trim(), {
        encryptionKey: effectiveKey,
      });

      setValidationResult({
        isValid: result.isValid,
        message: result.message,
        blockchainValid: result.blockchainValid,
        isRevoked: result.isRevoked,
        revokedAt: result.revokedAt,
        encrypted: result.encrypted,
        needsKey: result.needsKey,
        integrityVerified: result.integrityVerified,
        merkleVerified: result.merkleVerified,
      });

      if (result.certificate) {
        setCertificate(result.certificate);
      }

      if (result.isValid) {
        toast({
          title: 'Certificate Verified',
          description: result.merkleVerified
            ? 'Verified via Merkle batch proof on Ethereum.'
            : 'The certificate is verified and active on the blockchain.',
        });
      } else if (result.isRevoked) {
        toast({
          title: 'Certificate Revoked',
          description: 'This credential was formally revoked on-chain by the issuing authority.',
          variant: 'destructive',
        });
      } else {
        toast({
          title: result.needsKey ? 'Decryption Key Required' : 'Validation Notice',
          description: result.message,
          variant: 'destructive',
        });
      }
    } catch (error: unknown) {
      toast({
        title: 'Validation Error',
        description: error instanceof Error ? error.message : 'Could not complete verification.',
        variant: 'destructive',
      });
    } finally {
      setIsValidating(false);
    }
  }, [decryptionKey, toast]);

  useEffect(() => {
    // Extract optional #key=... fragment from URL (never sent to HTTP servers)
    let fragmentKey: string | undefined;
    if (typeof window !== 'undefined' && window.location.hash.includes('key=')) {
      const fragParams = new URLSearchParams(window.location.hash.replace(/^#/, ''));
      const k = fragParams.get('key');
      if (k) {
        fragmentKey = k;
        setDecryptionKey(k);
      }
    }

    if (queryHash) {
      setHash(queryHash);
      void executeValidation(queryHash, fragmentKey);
    }
  }, [queryHash, executeValidation]);

  const handlePdfVerificationFile = async (file?: File | null) => {
    if (!file) return;
    if (file.type !== 'application/pdf' && !file.name.toLowerCase().endsWith('.pdf')) {
      toast({
        title: 'PDF Required',
        description: 'Please drop or select a valid PDF certificate file.',
        variant: 'destructive',
      });
      return;
    }

    try {
      setIsCheckingPdf(true);
      const computedSha256 = await computeBlobSha256(file);

      // Case A: A certificate is already loaded — compare exact byte-hash directly
      if (certificate) {
        let expectedSha256 = certificate.pdfSha256?.toLowerCase();

        // Fallback: fetch pinned PDF binary from IPFS and compute its SHA-256
        if (!expectedSha256 && certificate.pdfIpfsHash) {
          try {
            const resp = await fetch(getIPFSGatewayUrl(certificate.pdfIpfsHash));
            if (resp.ok) {
              const ipfsBlob = await resp.blob();
              expectedSha256 = (await computeBlobSha256(ipfsBlob)).toLowerCase();
            }
          } catch {
            // Leave expectedSha256 undefined if gateway unreachable
          }
        }

        if (expectedSha256) {
          const matched = computedSha256 === expectedSha256;
          setPdfHashCheck({
            fileName: file.name,
            computedSha256,
            expectedSha256,
            matched,
            message: matched
              ? 'Exact byte-for-byte match! This PDF has NOT been altered since issuance.'
              : 'TAMPER WARNING: This PDF byte-hash does NOT match the authentic issued PDF.',
          });
          toast({
            title: matched ? 'PDF Integrity Verified' : 'PDF Hash Mismatch!',
            description: matched
              ? 'Every byte of the uploaded PDF matches the anchored record.'
              : 'This PDF appears to have been modified or is a different file.',
            variant: matched ? 'default' : 'destructive',
          });
          return;
        }
      }

      // Case B: No certificate loaded yet — search catalog by exact PDF SHA-256 byte-hash
      const matchedCert = await findCertificateByPdfSha256(computedSha256);
      if (matchedCert) {
        setHash(matchedCert.ipfsHash);
        setPdfHashCheck({
          fileName: file.name,
          computedSha256,
          expectedSha256: matchedCert.pdfSha256,
          matched: true,
          message: 'Matched authentic certificate record by PDF SHA-256 byte-hash. Verifying on-chain...',
        });
        await executeValidation(matchedCert.ipfsHash, matchedCert.encryptionKey);
      } else {
        setPdfHashCheck({
          fileName: file.name,
          computedSha256,
          matched: false,
          message:
            'No matching certificate found for this exact PDF SHA-256 hash. Either it was modified after issuance, or verify via QR/CID first to compare.',
        });
        toast({
          title: 'No Matching PDF Hash',
          description: 'This PDF file did not match any stored SHA-256 certificate digest.',
          variant: 'destructive',
        });
      }
    } catch (err: unknown) {
      toast({
        title: 'PDF Verification Error',
        description: err instanceof Error ? err.message : 'Failed to hash PDF file.',
        variant: 'destructive',
      });
    } finally {
      setIsCheckingPdf(false);
      if (pdfInputRef.current) pdfInputRef.current.value = '';
    }
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    void executeValidation(hash);
  };

  const sampleHash = 'QmfMcnU2nYp9zHmVMYJSeYysmwq55kCvpyMWybwQZqNScV';

  return (
    <Layout>
      <div className="animate-fade-in max-w-6xl mx-auto space-y-8">
        <header className="text-center max-w-2xl mx-auto">
          <span className="text-xs uppercase font-bold tracking-wider px-3 py-1 rounded-full bg-blue-100 text-blue-800">
            Public Cryptographic Verification
          </span>
          <h1 className="text-3xl sm:text-4xl font-extrabold text-gray-900 mt-3 mb-2">
            Verify Certificate Authenticity
          </h1>
          <p className="text-gray-600 text-sm">
            Instant decentralized validation against Ethereum smart contracts and IPFS immutable records.
          </p>
        </header>

        {/* Validation Input Card */}
        <Card className="glass-card max-w-3xl mx-auto shadow-md border-slate-200">
          <CardContent className="p-6">
            <form onSubmit={handleSubmit} className="space-y-4">
              <div>
                <label htmlFor="cert-hash" className="block text-sm font-semibold text-gray-800 mb-1">
                  Certificate IPFS Hash or Transaction Identifier
                </label>
                <div className="flex gap-2">
                  <div className="relative flex-1">
                    <Input
                      id="cert-hash"
                      type="text"
                      className="w-full pl-3 pr-8 font-mono text-xs sm:text-sm"
                      placeholder="e.g. QmfMcnU2nYp9zHmVMYJSeYysmwq55kCvpyMWybwQZqNScV"
                      value={hash}
                      onChange={(e) => setHash(e.target.value)}
                    />
                    {hash && (
                      <button
                        type="button"
                        onClick={() => setHash('')}
                        className="absolute right-2.5 top-2.5 text-xs text-gray-400 hover:text-gray-600"
                      >
                        ✕
                      </button>
                    )}
                  </div>
                  <Button
                    type="submit"
                    className="bg-blue-gradient text-white flex-shrink-0"
                    disabled={isValidating}
                  >
                    {isValidating ? (
                      <span className="flex items-center gap-1.5">
                        <span className="animate-spin h-3.5 w-3.5 border-2 border-white border-t-transparent rounded-full"></span>
                        Verifying...
                      </span>
                    ) : (
                      <span className="flex items-center gap-1.5">
                        <Search className="h-4 w-4" />
                        Verify
                      </span>
                    )}
                  </Button>
                </div>
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setScannerMode('camera');
                        setScannerOpen(true);
                      }}
                      className="text-xs h-8 flex items-center gap-1.5"
                    >
                      <Camera className="h-3.5 w-3.5 text-cypher-primary" />
                      Scan QR (Webcam)
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setScannerMode('upload');
                        setScannerOpen(true);
                      }}
                      className="text-xs h-8 flex items-center gap-1.5"
                    >
                      <Upload className="h-3.5 w-3.5 text-cypher-primary" />
                      Upload QR Image
                    </Button>
                  </div>

                  <button
                    type="button"
                    onClick={() => { setHash(sampleHash); void executeValidation(sampleHash); }}
                    className="text-cypher-primary hover:underline text-xs font-medium"
                  >
                    Use Sample Hash
                  </button>
                </div>
                <p className="text-xs text-gray-500">
                  Any employer or third-party can verify credentials via IPFS hash, QR code, or PDF file without creating an account.
                </p>

                {/* Optional AES-256-GCM Decryption Key Input */}
                {(validationResult?.needsKey || decryptionKey) && (
                  <div className="pt-2">
                    <label htmlFor="decrypt-key" className="text-xs font-semibold text-gray-700 flex items-center gap-1 mb-1">
                      <Lock className="h-3.5 w-3.5 text-emerald-600" />
                      AES-256-GCM Decryption Key (from QR #key= fragment)
                    </label>
                    <Input
                      id="decrypt-key"
                      type="text"
                      placeholder="Paste base64url key to decrypt private metadata"
                      value={decryptionKey}
                      onChange={(e) => setDecryptionKey(e.target.value)}
                      className="font-mono text-xs"
                    />
                  </div>
                )}

                {/* Drag-and-Drop PDF Byte-Hash Verification Zone */}
                <div
                  onDragOver={(e) => {
                    e.preventDefault();
                    setIsDraggingPdf(true);
                  }}
                  onDragLeave={() => setIsDraggingPdf(false)}
                  onDrop={(e) => {
                    e.preventDefault();
                    setIsDraggingPdf(false);
                    void handlePdfVerificationFile(e.dataTransfer.files?.[0]);
                  }}
                  onClick={() => pdfInputRef.current?.click()}
                  className={`mt-3 p-4 rounded-xl border-2 border-dashed cursor-pointer transition-colors text-center ${
                    isDraggingPdf
                      ? 'border-cypher-primary bg-blue-50'
                      : 'border-slate-300 bg-slate-50/70 hover:border-cypher-primary/60'
                  }`}
                >
                  <input
                    ref={pdfInputRef}
                    type="file"
                    accept="application/pdf,.pdf"
                    className="hidden"
                    onChange={(e) => void handlePdfVerificationFile(e.target.files?.[0])}
                  />
                  <FileCheck2 className="h-6 w-6 mx-auto text-cypher-primary mb-1" />
                  <p className="text-xs font-semibold text-slate-800">
                    {isCheckingPdf
                      ? 'Computing SHA-256 byte-hash...'
                      : 'Drag & Drop Certificate PDF for Exact SHA-256 Tamper Check'}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Detects even a 1-byte modification to the downloaded PDF (processed locally in your browser).
                  </p>
                </div>

                {pdfHashCheck && (
                  <div
                    className={`mt-2 p-3 rounded-lg border text-xs space-y-1 ${
                      pdfHashCheck.matched
                        ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                        : 'bg-red-50 border-red-200 text-red-900'
                    }`}
                  >
                    <div className="flex items-center gap-1.5 font-semibold">
                      {pdfHashCheck.matched ? (
                        <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                      ) : (
                        <XCircle className="h-4 w-4 text-red-600" />
                      )}
                      <span>
                        {pdfHashCheck.fileName}: {pdfHashCheck.matched ? 'PDF Integrity Verified' : 'Hash Mismatch / Not Found'}
                      </span>
                    </div>
                    <p>{pdfHashCheck.message}</p>
                    <div className="font-mono text-[10px] break-all opacity-90">
                      <div>Computed SHA-256: {pdfHashCheck.computedSha256}</div>
                      {pdfHashCheck.expectedSha256 && <div>Expected SHA-256: {pdfHashCheck.expectedSha256}</div>}
                    </div>
                  </div>
                )}
              </div>
            </form>
          </CardContent>
        </Card>

        {/* Verification Result Section */}
        {validationResult && (
          <div className="max-w-4xl mx-auto space-y-6 animate-in fade-in duration-300">
            {/* Status Banner */}
            <div className={`p-5 rounded-xl border flex items-start gap-4 ${
              validationResult.isValid
                ? 'bg-green-50 border-green-200 text-green-900'
                : validationResult.isRevoked
                ? 'bg-red-50 border-red-200 text-red-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}>
              {validationResult.isValid ? (
                <ShieldCheck className="h-8 w-8 text-green-600 flex-shrink-0 mt-0.5" />
              ) : validationResult.isRevoked ? (
                <ShieldAlert className="h-8 w-8 text-red-600 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertTriangle className="h-8 w-8 text-amber-600 flex-shrink-0 mt-0.5" />
              )}

              <div className="space-y-1">
                <div className="flex items-center gap-2">
                  <h3 className="text-lg font-bold">
                    {validationResult.isValid
                      ? 'Authentic & Blockchain Verified'
                      : validationResult.isRevoked
                      ? 'Certificate Has Been Revoked'
                      : 'Verification Incomplete or Expired'}
                  </h3>
                </div>
                <p className="text-sm">
                  {validationResult.message}
                </p>
                {validationResult.isRevoked && validationResult.revokedAt && (
                  <p className="text-xs text-red-700 font-medium">
                    Revocation Timestamp: {new Date(validationResult.revokedAt).toLocaleString()}
                  </p>
                )}

                <div className="flex flex-wrap gap-1.5 pt-1">
                  {validationResult.encrypted && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-emerald-100 text-emerald-800 border border-emerald-200">
                      <Lock className="h-3 w-3" /> AES-256-GCM Encrypted
                    </span>
                  )}
                  {validationResult.integrityVerified === true && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-blue-100 text-blue-800 border border-blue-200">
                      <CheckCircle2 className="h-3 w-3" /> SHA-256 Integrity Verified
                    </span>
                  )}
                  {validationResult.merkleVerified && (
                    <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-medium bg-purple-100 text-purple-800 border border-purple-200">
                      <GitBranch className="h-3 w-3" /> Merkle Batch Proof Verified
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Certificate Details & Preview */}
            {certificate && (
              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                <div className="lg:col-span-2">
                  <CertificatePreview
                    certificate={certificate}
                    templateType={certificate.templateType || 'classic'}
                  />
                </div>

                <div className="lg:col-span-1 space-y-4">
                  <Card className="glass-card">
                    <CardContent className="p-5 space-y-4">
                      <h4 className="font-bold text-gray-900 text-sm border-b pb-2">
                        On-Chain Metadata
                      </h4>

                      <div className="space-y-3 text-xs">
                        <div>
                          <span className="text-gray-500 block">Recipient</span>
                          <span className="font-semibold text-gray-900 text-sm">
                            {certificate.firstName} {certificate.lastName}
                          </span>
                        </div>

                        <div>
                          <span className="text-gray-500 block">Course / Qualification</span>
                          <span className="font-medium text-gray-900">
                            {certificate.certifiedFor}
                          </span>
                        </div>

                        <div>
                          <span className="text-gray-500 block">Awarding Organization</span>
                          <span className="font-medium text-gray-900">
                            {certificate.organization}
                          </span>
                        </div>

                        {(certificate.college || certificate.department) && (
                          <div>
                            <span className="text-gray-500 block">College & Department</span>
                            <span className="font-medium text-gray-900">
                              {[certificate.college, certificate.department].filter(Boolean).join(' • ')}
                            </span>
                          </div>
                        )}

                        {certificate.universityOrderNumber && (
                          <div>
                            <span className="text-gray-500 block">University Order Number</span>
                            <span className="font-mono font-medium text-gray-900">
                              {certificate.universityOrderNumber}
                            </span>
                          </div>
                        )}

                        {certificate.universityOrderDate && (
                          <div>
                            <span className="text-gray-500 block">University Order Date</span>
                            <span className="font-medium text-gray-900">
                              {new Date(certificate.universityOrderDate).toLocaleDateString()}
                            </span>
                          </div>
                        )}

                        <div>
                          <span className="text-gray-500 block">Issued Date</span>
                          <span className="font-medium text-gray-900">
                            {new Date(certificate.issuedOn).toLocaleDateString()}
                          </span>
                        </div>

                        {certificate.expiresOn && (
                          <div>
                            <span className="text-gray-500 block">Expiration</span>
                            <span className="font-medium text-gray-900">
                              {new Date(certificate.expiresOn).toLocaleDateString()}
                            </span>
                          </div>
                        )}

                        {certificate.certificateIdOnChain && (
                          <div className="pt-2 border-t">
                            <span className="text-gray-500 block mb-1">On-Chain Certificate ID (Keccak256)</span>
                            <div className="bg-gray-100 p-2 rounded text-[11px] font-mono break-all">
                              {certificate.certificateIdOnChain}
                            </div>
                          </div>
                        )}

                        <div className="pt-2 border-t">
                          <span className="text-gray-500 block mb-1">IPFS Metadata CID</span>
                          <div className="flex items-center gap-1 bg-gray-100 p-2 rounded text-[11px] font-mono break-all">
                            <span>{certificate.ipfsHash}</span>
                          </div>
                          <a
                            href={getIPFSGatewayUrl(certificate.ipfsHash)}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="mt-2 text-cypher-primary hover:underline text-xs flex items-center gap-1"
                          >
                            View Raw IPFS Payload <ExternalLink className="h-3 w-3" />
                          </a>
                        </div>

                        {certificate.pdfIpfsHash && (
                          <div className="pt-2 border-t">
                            <span className="text-gray-500 block mb-1">Immutable PDF on IPFS</span>
                            <div className="flex items-center gap-1 bg-gray-100 p-2 rounded text-[11px] font-mono break-all">
                              <span>{certificate.pdfIpfsHash}</span>
                            </div>
                            <a
                              href={getIPFSGatewayUrl(certificate.pdfIpfsHash)}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="mt-2 text-cypher-primary hover:underline text-xs flex items-center gap-1 font-medium"
                            >
                              <FileText className="h-3 w-3" />
                              Open Stored IPFS PDF <ExternalLink className="h-3 w-3" />
                            </a>
                          </div>
                        )}
                      </div>
                    </CardContent>
                  </Card>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      <QRScannerModal
        open={scannerOpen}
        initialMode={scannerMode}
        onOpenChange={setScannerOpen}
        onScanSuccess={(extractedHash, scannedKey) => {
          setHash(extractedHash);
          if (scannedKey) setDecryptionKey(scannedKey);
          void executeValidation(extractedHash, scannedKey);
        }}
      />
    </Layout>
  );
};

export default ValidateCertificate;
