import React from 'react';
import { Certificate, CertificateData } from '@/types/certificate';
import Logo from '../Logo';
import CertificateQRCode from '../CertificateQRCode';

interface ClassicTemplateProps {
  data: Certificate | CertificateData;
  certificate?: Certificate | null;
}

const ClassicTemplate: React.FC<ClassicTemplateProps> = ({ data, certificate }) => {
  const fullName = `${data.firstName} ${data.lastName}`;

  const formatDate = (dateString: string) => {
    const date = new Date(dateString);
    return Number.isNaN(date.getTime())
      ? dateString
      : date.toLocaleDateString('en-US', {
          year: 'numeric',
          month: 'long',
          day: 'numeric',
        });
  };

  const assignedDate = data.assignedDate ? formatDate(data.assignedDate) : 'N/A';
  const issuedDate = certificate?.issuedOn ? formatDate(certificate.issuedOn) : assignedDate;

  return (
    <div className="certificate-template max-w-2xl mx-auto border-4 border-blue-100 rounded-lg p-8 bg-white shadow-lg">
      <div className="certificate-header flex justify-between items-center mb-5">
        <Logo size="md" showText={true} />
        <div className="text-xs text-right text-gray-500 space-y-0.5 max-w-[260px]">
          {certificate && (
            <div className="truncate">Certificate ID: <span className="font-mono">{certificate.id}</span></div>
          )}
          {certificate?.ipfsHash && (
            <div className="truncate">IPFS: <span className="font-mono">{certificate.ipfsHash}</span></div>
          )}
          {data.universityOrderNumber && (
            <div>Order No: <span className="font-mono">{data.universityOrderNumber}</span></div>
          )}
        </div>
      </div>

      {certificate && (
        <div className="mb-4 text-center">
          <span className="certificate-verification inline-block bg-blue-50 text-blue-600 px-3 py-1 rounded-full text-sm font-medium">
            Blockchain Verified
          </span>
        </div>
      )}

      <div className="text-center mb-5">
        <h1 className="certificate-title text-2xl font-bold text-indigo-600 uppercase tracking-wider">
          CERTIFICATE OF EXCELLENCE
        </h1>
      </div>

      <div className="text-center mb-6">
        <p className="text-gray-600 mb-4">This certifies that</p>
        <div className="certificate-recipient">
          <h2 className="text-3xl font-bold mb-1">{fullName}</h2>
          <div className="w-24 h-1 bg-indigo-500 mx-auto"></div>
        </div>
        <p className="text-gray-600 mb-4 mt-6">has successfully completed</p>
        <h3 className="text-2xl font-semibold text-blue-600 mb-4">
          {data.certifiedFor}
        </h3>

        {(data.college || data.department) && (
          <p className="text-sm text-gray-600 mb-3">
            {[data.department, data.college].filter(Boolean).join(' • ')}
          </p>
        )}

        <p className="certificate-date">
          Awarded on {issuedDate} by
        </p>
        <p className="certificate-issuer">
          {data.organization}
        </p>
        {data.universityOrderDate && (
          <p className="text-xs text-gray-500 mt-1">
            University Order Date: {formatDate(data.universityOrderDate)}
          </p>
        )}
      </div>

      <div className="certificate-footer flex flex-col items-center mt-6">
        <div className="w-full flex justify-between items-center gap-4">
          <div className="certificate-signature text-center flex-1">
            <div className="signature-line w-24 border-t border-gray-400 mx-auto"></div>
            <p className="certificate-signature-label mt-2 text-xs text-gray-600">Issuer Signature</p>
          </div>

          <div className="px-2 flex flex-col items-center gap-1.5">
            <img src="/image.png" alt="Seal" className="h-14" />
            <span className="font-medium text-xs text-center text-gray-700">
              Verified by {data.organization || 'Cypher Authority'}
            </span>
          </div>

          <div className="flex-1 flex justify-center">
            <CertificateQRCode ipfsHash={certificate?.ipfsHash} encryptionKey={certificate?.encryptionKey} size={76} />
          </div>
        </div>
      </div>

      {certificate && (
        <div className="certificate-verification-info mt-4 pt-3 border-t border-gray-200 text-center">
          <p className="text-xs text-gray-500 break-all">
            Scan the QR code or verify online using the IPFS hash: <span className="font-mono">{certificate.ipfsHash}</span>
          </p>
        </div>
      )}
    </div>
  );
};

export default ClassicTemplate;
