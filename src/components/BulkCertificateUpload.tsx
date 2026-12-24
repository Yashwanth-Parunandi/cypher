import React, { useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import { z } from 'zod';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Progress } from '@/components/ui/progress';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { useToast } from '@/hooks/use-toast';
import { CertificateData } from '@/types/certificate';
import { User } from '@/types/user';
import { BulkBatchResult, issueBulkCertificatesBatch } from '@/services/certificateService';
import { CertificateTemplate } from '@/components/templates/TemplateSelector';
import { buildCertificateVerificationUrl } from '@/lib/qrUtils';
import {
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Lock,
  ShieldAlert,
  Upload,
  AlertCircle,
} from 'lucide-react';

const rowSchema = z.object({
  firstName: z.string().trim().min(1, 'First name required'),
  lastName: z.string().trim().min(1, 'Last name required'),
  organization: z.string().trim().min(1, 'Organization required'),
  certifiedFor: z.string().trim().min(1, 'Course/degree required'),
  recipientEmail: z.string().trim().email('Valid email required'),
  college: z.string().trim().optional().default(''),
  department: z.string().trim().optional().default(''),
  universityOrderNumber: z.string().trim().optional().default(''),
  universityOrderDate: z.string().trim().optional().default(''),
  assignedDate: z.string().trim().optional().default(''),
  duration: z.string().trim().optional().default(''),
});

interface ParsedRow {
  rowNumber: number;
  data?: CertificateData;
  raw: Record<string, unknown>;
  error?: string;
}

interface BulkCertificateUploadProps {
  user: User;
  isMetaMaskConnected: boolean;
  selectedTemplate: CertificateTemplate;
}

const SAMPLE_ROWS = [
  {
    firstName: 'Aarav',
    lastName: 'Sharma',
    organization: 'Cypher University',
    certifiedFor: 'B.Tech Computer Science',
    recipientEmail: 'aarav.sharma@example.com',
    college: 'College of Engineering',
    department: 'Computer Science',
    universityOrderNumber: 'UO-2026-2001',
    universityOrderDate: '2026-06-15',
    assignedDate: '2026-06-20',
    duration: '4',
  },
  {
    firstName: 'Diya',
    lastName: 'Patel',
    organization: 'Cypher University',
    certifiedFor: 'B.Tech Computer Science',
    recipientEmail: 'diya.patel@example.com',
    college: 'College of Engineering',
    department: 'Computer Science',
    universityOrderNumber: 'UO-2026-2002',
    universityOrderDate: '2026-06-15',
    assignedDate: '2026-06-20',
    duration: '4',
  },
];

const BulkCertificateUpload: React.FC<BulkCertificateUploadProps> = ({
  user,
  isMetaMaskConnected,
  selectedTemplate,
}) => {
  const { toast } = useToast();
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  const [parsedRows, setParsedRows] = useState<ParsedRow[]>([]);
  const [fileName, setFileName] = useState<string>('');
  const [encryptPayload, setEncryptPayload] = useState<boolean>(true);
  const [isProcessing, setIsProcessing] = useState<boolean>(false);
  const [progress, setProgress] = useState<number>(0);
  const [statusMessage, setStatusMessage] = useState<string>('');
  const [batchResult, setBatchResult] = useState<BulkBatchResult | null>(null);

  const validRows = parsedRows.filter((r): r is ParsedRow & { data: CertificateData } => Boolean(r.data));
  const invalidRows = parsedRows.filter((r) => Boolean(r.error));

  const handleDownloadTemplate = () => {
    const ws = XLSX.utils.json_to_sheet(SAMPLE_ROWS);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Certificates');
    XLSX.writeFile(wb, 'cypher_bulk_certificates_template.xlsx');
  };

  const handleFileChange = async (file?: File | null) => {
    if (!file) return;
    setBatchResult(null);
    setFileName(file.name);

    try {
      const buffer = await file.arrayBuffer();
      const workbook = XLSX.read(buffer, { type: 'array' });
      const sheetName = workbook.SheetNames[0];
      if (!sheetName) {
        throw new Error('The uploaded spreadsheet contains no sheets.');
      }

      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(workbook.Sheets[sheetName], {
        defval: '',
      });

      if (rawRows.length === 0) {
        throw new Error('No data rows found in the uploaded file.');
      }

      const normalized: ParsedRow[] = rawRows.map((raw, idx) => {
        const mapped = {
          firstName: String(raw.firstName ?? raw['First Name'] ?? ''),
          lastName: String(raw.lastName ?? raw['Last Name'] ?? ''),
          organization: String(raw.organization ?? raw['Organization'] ?? ''),
          certifiedFor: String(raw.certifiedFor ?? raw['Course'] ?? raw['Degree'] ?? ''),
          recipientEmail: String(raw.recipientEmail ?? raw['Email'] ?? ''),
          college: String(raw.college ?? raw['College'] ?? ''),
          department: String(raw.department ?? raw['Department'] ?? ''),
          universityOrderNumber: String(raw.universityOrderNumber ?? raw['Order Number'] ?? ''),
          universityOrderDate: String(raw.universityOrderDate ?? raw['Order Date'] ?? ''),
          assignedDate: String(raw.assignedDate ?? raw['Issue Date'] ?? ''),
          duration: String(raw.duration ?? raw['Duration'] ?? ''),
        };

        const check = rowSchema.safeParse(mapped);
        if (!check.success) {
          const msg = check.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
          return { rowNumber: idx + 2, raw, error: msg };
        }

        return {
          rowNumber: idx + 2,
          raw,
          data: {
            firstName: check.data.firstName,
            lastName: check.data.lastName,
            organization: check.data.organization,
            certifiedFor: check.data.certifiedFor,
            recipientEmail: check.data.recipientEmail,
            college: check.data.college || undefined,
            department: check.data.department || undefined,
            universityOrderNumber: check.data.universityOrderNumber || undefined,
            universityOrderDate: check.data.universityOrderDate || undefined,
            assignedDate: check.data.assignedDate || new Date().toISOString().split('T')[0],
            duration: check.data.duration || undefined,
            templateType: selectedTemplate,
          },
        };
      });

      setParsedRows(normalized);
      toast({
        title: 'Spreadsheet Parsed',
        description: `Found ${normalized.filter((r) => r.data).length} valid rows and ${normalized.filter((r) => r.error).length} invalid rows.`,
      });
    } catch (err: unknown) {
      toast({
        title: 'File Parse Error',
        description: err instanceof Error ? err.message : 'Could not read CSV/Excel file.',
        variant: 'destructive',
      });
      setParsedRows([]);
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  };

  const handleIssueBatch = async () => {
    if (!isMetaMaskConnected) {
      toast({
        title: 'MetaMask Required',
        description: 'Connect your authorized wallet to anchor the Merkle root on-chain.',
        variant: 'destructive',
      });
      return;
    }
    if (validRows.length === 0) {
      toast({
        title: 'No Valid Rows',
        description: 'Upload a CSV or Excel file with at least one valid certificate row.',
        variant: 'destructive',
      });
      return;
    }

    try {
      setIsProcessing(true);
      setProgress(5);
      setStatusMessage(`Preparing ${validRows.length} certificates...`);

      const result = await issueBulkCertificatesBatch(
        validRows.map((r) => r.data),
        user,
        {
          encrypt: encryptPayload,
          onProgress: (done, total, msg) => {
            const pct = total > 0 ? Math.min(95, Math.round((done / total) * 85) + 5) : 50;
            setProgress(pct);
            setStatusMessage(msg);
          },
        }
      );

      setProgress(100);
      setStatusMessage('Batch complete!');
      setBatchResult(result);

      if (result.blockchainValid) {
        toast({
          title: 'Merkle Batch Anchored!',
          description: `${result.certificates.length} certificates anchored in 1 on-chain transaction.`,
        });
      } else {
        toast({
          title: 'Pinned to IPFS (Pending On-Chain)',
          description: result.onChainError || 'Merkle root transaction could not be completed.',
          variant: 'destructive',
        });
      }
    } catch (err: unknown) {
      toast({
        title: 'Bulk Issuance Failed',
        description: err instanceof Error ? err.message : 'Could not complete bulk issuance.',
        variant: 'destructive',
      });
    } finally {
      setIsProcessing(false);
    }
  };

  const handleDownloadReport = () => {
    if (!batchResult) return;
    const reportRows = batchResult.certificates.map((cert) => ({
      Recipient: `${cert.firstName} ${cert.lastName}`,
      Email: cert.recipientEmail,
      Course: cert.certifiedFor,
      OrderNumber: cert.universityOrderNumber || '',
      IPFS_CID: cert.ipfsHash,
      Encrypted: cert.encrypted ? 'AES-256-GCM' : 'No',
      PlaintextSHA256: cert.plaintextSha256 || '',
      EncryptionKey: cert.encryptionKey || '',
      MerkleRoot: cert.merkleRoot || '',
      BatchId: cert.batchId || '',
      TxHash: cert.txHash || '',
      VerificationURL: buildCertificateVerificationUrl(cert.ipfsHash, cert.encryptionKey),
    }));

    const ws = XLSX.utils.json_to_sheet(reportRows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'BatchReport');
    XLSX.writeFile(wb, `cypher_${batchResult.batchId}_report.xlsx`);
  };

  return (
    <Card className="glass-card border-slate-200">
      <CardHeader>
        <CardTitle className="flex items-center gap-2 text-lg">
          <FileSpreadsheet className="h-5 w-5 text-cypher-primary" />
          CSV / Excel Bulk Issuance (Merkle Root Batching)
        </CardTitle>
        <CardDescription>
          Upload a graduating class spreadsheet to pin all certificates to IPFS and anchor 1 single Merkle root on Ethereum — reducing gas from O(N) to O(1).
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.xlsx,.xls"
              className="hidden"
              onChange={(e) => void handleFileChange(e.target.files?.[0])}
            />
            <Button
              type="button"
              variant="outline"
              onClick={() => fileInputRef.current?.click()}
              disabled={isProcessing}
              className="gap-1.5"
            >
              <Upload className="h-4 w-4 text-cypher-primary" />
              {fileName ? `Replace File (${fileName})` : 'Upload CSV / XLSX'}
            </Button>

            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={handleDownloadTemplate}
              className="gap-1.5 text-xs"
            >
              <Download className="h-3.5 w-3.5" />
              Download Sample Template
            </Button>
          </div>

          <div className="flex items-center gap-2">
            <Switch
              id="bulk-encrypt"
              checked={encryptPayload}
              onCheckedChange={setEncryptPayload}
              disabled={isProcessing}
            />
            <Label htmlFor="bulk-encrypt" className="text-xs flex items-center gap-1 cursor-pointer">
              <Lock className="h-3.5 w-3.5 text-emerald-600" />
              AES-256-GCM Encrypt
            </Label>
          </div>
        </div>

        {/* Preview Table */}
        {parsedRows.length > 0 && (
          <div className="space-y-3">
            <div className="flex flex-wrap gap-3 text-xs font-medium">
              <span className="px-2.5 py-1 rounded-full bg-green-100 text-green-800">
                Valid Rows: {validRows.length}
              </span>
              {invalidRows.length > 0 && (
                <span className="px-2.5 py-1 rounded-full bg-red-100 text-red-800">
                  Invalid Rows (Skipped): {invalidRows.length}
                </span>
              )}
            </div>

            <div className="border rounded-lg overflow-x-auto max-h-64 overflow-y-auto">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-100 text-slate-700 sticky top-0">
                  <tr>
                    <th className="p-2">Row</th>
                    <th className="p-2">Recipient</th>
                    <th className="p-2">Course / Degree</th>
                    <th className="p-2">Order No.</th>
                    <th className="p-2">Email</th>
                    <th className="p-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {parsedRows.map((row) => (
                    <tr key={row.rowNumber} className="border-t">
                      <td className="p-2 font-mono">{row.rowNumber}</td>
                      <td className="p-2">
                        {row.data ? `${row.data.firstName} ${row.data.lastName}` : String(row.raw.firstName || '-')}
                      </td>
                      <td className="p-2">{row.data?.certifiedFor || String(row.raw.certifiedFor || '-')}</td>
                      <td className="p-2 font-mono">{row.data?.universityOrderNumber || '-'}</td>
                      <td className="p-2">{row.data?.recipientEmail || String(row.raw.recipientEmail || '-')}</td>
                      <td className="p-2">
                        {row.error ? (
                          <span className="text-red-600 flex items-center gap-1" title={row.error}>
                            <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
                            {row.error}
                          </span>
                        ) : (
                          <span className="text-green-700 font-medium">Ready</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        {/* Progress Bar */}
        {isProcessing && (
          <div className="space-y-2 p-3 rounded-lg bg-blue-50 border border-blue-200">
            <div className="flex justify-between text-xs text-blue-900 font-medium">
              <span>{statusMessage}</span>
              <span>{progress}%</span>
            </div>
            <Progress value={progress} className="h-2" />
          </div>
        )}

        {/* Submit Button */}
        <Button
          type="button"
          onClick={() => void handleIssueBatch()}
          disabled={isProcessing || validRows.length === 0 || !isMetaMaskConnected}
          className="w-full bg-blue-gradient text-white"
        >
          {isProcessing
            ? 'Processing Merkle Batch...'
            : `Pin & Anchor ${validRows.length || 0} Certificate${validRows.length === 1 ? '' : 's'} (1 MetaMask Tx)`}
        </Button>

        {!isMetaMaskConnected && (
          <p className="text-xs text-amber-700 bg-amber-50 p-2.5 rounded-lg border border-amber-200">
            ⚠️ Connect your MetaMask wallet above to sign the single Merkle root anchoring transaction.
          </p>
        )}

        {/* Result Summary */}
        {batchResult && (
          <div
            className={`p-4 rounded-xl border space-y-2 text-xs ${
              batchResult.blockchainValid
                ? 'bg-green-50 border-green-200 text-green-900'
                : 'bg-amber-50 border-amber-200 text-amber-900'
            }`}
          >
            <div className="flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-semibold text-sm">
                {batchResult.blockchainValid ? (
                  <CheckCircle2 className="h-5 w-5 text-green-600" />
                ) : (
                  <ShieldAlert className="h-5 w-5 text-amber-600" />
                )}
                <span>
                  {batchResult.blockchainValid
                    ? `Batch ${batchResult.batchId} Anchored On-Chain!`
                    : `Batch ${batchResult.batchId} Pinned (Pending On-Chain)`}
                </span>
              </div>
              <Button size="sm" variant="outline" className="bg-white gap-1.5 text-xs" onClick={handleDownloadReport}>
                <Download className="h-3.5 w-3.5" />
                Export Report (.xlsx)
              </Button>
            </div>
            {batchResult.onChainError && (
              <p className="text-amber-800">{batchResult.onChainError}</p>
            )}
            <div className="font-mono break-all space-y-1 pt-1">
              <div><strong>Merkle Root:</strong> {batchResult.merkleRoot}</div>
              {batchResult.batchIpfsCid && <div><strong>Batch Manifest CID:</strong> {batchResult.batchIpfsCid}</div>}
              {batchResult.txHash && <div><strong>Tx Hash:</strong> {batchResult.txHash}</div>}
            </div>
          </div>
        )}
      </CardContent>
    </Card>
  );
};

export default BulkCertificateUpload;
