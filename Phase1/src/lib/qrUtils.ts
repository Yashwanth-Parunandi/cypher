import QRCode from 'qrcode';
import jsQR from 'jsqr';
import { normalizeIPFSHash } from '@/lib/ipfs';

/**
 * Build the public verification URL encoded inside certificate QR codes.
 */
export function buildCertificateVerificationUrl(ipfsHash: string): string {
  const { raw } = normalizeIPFSHash(ipfsHash);
  const origin = typeof window !== 'undefined' && window.location?.origin
    ? window.location.origin
    : '';
  return origin ? `${origin}/validate?hash=${encodeURIComponent(raw)}` : raw;
}

/**
 * Generate a crisp PNG Data URL for a QR code so both DOM previews and
 * html2canvas PDF exports render reliably without SVG serialization issues.
 */
export async function generateQRCodeDataUrl(value: string, size = 180): Promise<string> {
  return QRCode.toDataURL(value, {
    width: size,
    margin: 1,
    errorCorrectionLevel: 'M',
    color: {
      dark: '#0f172a',
      light: '#ffffff',
    },
  });
}

/**
 * Extract a normalized IPFS CID / certificate hash from a scanned QR payload.
 * Supports full verification URLs, gateway URLs, ipfs:// URIs, JSON payloads,
 * or raw CID strings.
 */
export function extractCertificateHashFromQR(rawText: string): string {
  const trimmed = (rawText || '').trim();
  if (!trimmed) {
    throw new Error('QR code did not contain any text.');
  }

  // 1. Try JSON payload
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      const parsed = JSON.parse(trimmed);
      const candidate = parsed?.ipfsHash || parsed?.cid || parsed?.hash;
      if (typeof candidate === 'string' && candidate.trim()) {
        return normalizeIPFSHash(candidate).raw;
      }
    } catch {
      // Fall through to URL / raw hash parsing
    }
  }

  // 2. Try URL (?hash=... or ?cid=... or /ipfs/...)
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      const paramHash = url.searchParams.get('hash') || url.searchParams.get('cid');
      if (paramHash && paramHash.trim()) {
        return normalizeIPFSHash(paramHash).raw;
      }
    } catch {
      // Fall through
    }
  }

  // 3. Fall back to normalizeIPFSHash (handles ipfs://, /ipfs/, gateway URLs, or raw CID)
  return normalizeIPFSHash(trimmed).raw;
}

function scanCanvasWithJsQR(
  sourceCanvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  width: number,
  height: number
): string | null {
  const imageData = ctx.getImageData(0, 0, width, height);
  const code = jsQR(imageData.data, imageData.width, imageData.height, {
    inversionAttempts: 'attemptBoth',
  });
  return code?.data || null;
}

/**
 * Decode a QR code from an uploaded image file (PNG, JPG, WEBP, etc.).
 * Uses multi-scale passes so both cropped QR images and full certificate screenshots decode cleanly.
 */
export async function decodeQRCodeFromImageFile(file: File): Promise<string> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('Could not load the selected image file.'));
      image.src = objectUrl;
    });

    const naturalW = img.naturalWidth || img.width;
    const naturalH = img.naturalHeight || img.height;
    if (!naturalW || !naturalH) {
      throw new Error('The selected image has invalid dimensions.');
    }

    // Try native size (capped at 2000px) and a 1000px scaled pass for high-DPI photos
    const maxDim = Math.max(naturalW, naturalH);
    const scales = maxDim > 1400 ? [Math.min(1, 2000 / maxDim), 1000 / maxDim] : [1, 1.5];

    for (const scale of scales) {
      const w = Math.max(1, Math.round(naturalW * scale));
      const h = Math.max(1, Math.round(naturalH * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      if (!ctx) continue;

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, w, h);
      ctx.drawImage(img, 0, 0, w, h);

      const decoded = scanCanvasWithJsQR(canvas, ctx, w, h);
      if (decoded) {
        return decoded;
      }
    }

    throw new Error('No QR code was detected in that image. Try cropping closer to the QR code.');
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}
