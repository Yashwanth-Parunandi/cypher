import React, { useEffect, useState } from 'react';
import { QrCode } from 'lucide-react';
import { buildCertificateVerificationUrl, generateQRCodeDataUrl } from '@/lib/qrUtils';

interface CertificateQRCodeProps {
  ipfsHash?: string;
  encryptionKey?: string;
  size?: number;
  className?: string;
}

const CertificateQRCode: React.FC<CertificateQRCodeProps> = ({
  ipfsHash,
  encryptionKey,
  size = 76,
  className = '',
}) => {
  const [qrDataUrl, setQrDataUrl] = useState<string>('');

  useEffect(() => {
    let cancelled = false;

    if (!ipfsHash) {
      setQrDataUrl('');
      return;
    }

    const verificationUrl = buildCertificateVerificationUrl(ipfsHash, encryptionKey);
    void generateQRCodeDataUrl(verificationUrl, size * 2)
      .then((url) => {
        if (!cancelled) {
          setQrDataUrl(url);
        }
      })
      .catch((error) => {
        console.warn('Failed to render certificate QR code:', error);
        if (!cancelled) {
          setQrDataUrl('');
        }
      });

    return () => {
      cancelled = true;
    };
  }, [ipfsHash, encryptionKey, size]);

  if (!ipfsHash || !qrDataUrl) {
    return (
      <div
        className={`flex flex-col items-center justify-center border border-dashed border-gray-300 rounded bg-gray-50 text-gray-400 ${className}`}
        style={{ width: size, height: size }}
        title="QR code is generated once the certificate is minted on IPFS & Ethereum"
      >
        <QrCode className="h-5 w-5 mb-0.5" />
        <span className="text-[8px] leading-tight text-center px-1">QR on Mint</span>
      </div>
    );
  }

  return (
    <div className={`flex flex-col items-center ${className}`}>
      <div className="p-1 bg-white border border-gray-200 rounded shadow-xs">
        <img
          src={qrDataUrl}
          alt="Certificate Verification QR Code"
          width={size}
          height={size}
          className="block"
          style={{ width: size, height: size }}
        />
      </div>
      <span className="text-[9px] text-gray-500 mt-1 tracking-tight">Scan to Verify</span>
    </div>
  );
};

export default CertificateQRCode;
