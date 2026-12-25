import html2canvas from 'html2canvas';
import jsPDF from 'jspdf';
import { Certificate } from '@/types/certificate';
import { normalizeIPFSHash } from '@/lib/ipfs';

const API_BASE_URL = (import.meta.env.VITE_API_BASE_URL || 'http://localhost:4000').replace(/\/+$/, '');

const PDF_IPFS_GATEWAYS = [
  `${API_BASE_URL}/api/ipfs/`,
  'https://gateway.pinata.cloud/ipfs/',
  'https://ipfs.io/ipfs/',
  'https://dweb.link/ipfs/',
];

async function waitForImages(container: HTMLElement): Promise<void> {
  const images = Array.from(container.querySelectorAll('img'));
  await Promise.all(
    images.map((img) => {
      if (img.complete && img.naturalWidth > 0) {
        return Promise.resolve();
      }
      return new Promise<void>((resolve) => {
        const done = () => resolve();
        img.addEventListener('load', done, { once: true });
        img.addEventListener('error', done, { once: true });
        setTimeout(done, 1500);
      });
    })
  );
}

/**
 * Renders a certificate DOM element into a landscape A4 PDF Blob.
 * Used both for client-side PDF downloads and for pinning the generated PDF to IPFS.
 */
export const generateCertificatePDFBlob = async (
  element: HTMLElement
): Promise<Blob | null> => {
  if (!element) {
    console.error('No element provided for PDF generation');
    return null;
  }

  let clone: HTMLElement | null = null;
  try {
    await new Promise((resolve) => setTimeout(resolve, 250));

    clone = element.cloneNode(true) as HTMLElement;
    clone.style.position = 'fixed';
    clone.style.top = '0px';
    clone.style.left = '0px';
    clone.style.zIndex = '-9999';
    clone.style.pointerEvents = 'none';
    clone.style.width = '1120px';
    clone.style.height = 'auto';
    clone.style.minHeight = '792px';
    clone.style.backgroundColor = '#ffffff';
    clone.style.padding = '24px';
    clone.style.boxSizing = 'border-box';
    clone.style.overflow = 'visible';
    clone.style.display = 'block';

    // Ensure template containers expand cleanly and gradient-text renders as solid text in html2canvas
    clone.querySelectorAll('.certificate-template').forEach((el) => {
      const htmlEl = el as HTMLElement;
      htmlEl.style.height = 'auto';
      htmlEl.style.maxWidth = '100%';
      htmlEl.style.overflow = 'visible';
    });

    clone.querySelectorAll('.gradient-text').forEach((el) => {
      const htmlEl = el as HTMLElement;
      htmlEl.style.background = 'none';
      htmlEl.style.backgroundImage = 'none';
      htmlEl.style.webkitBackgroundClip = 'border-box';
      htmlEl.style.backgroundClip = 'border-box';
      htmlEl.style.webkitTextFillColor = '#4f46e5';
      htmlEl.style.color = '#4f46e5';
    });

    const styleElement = document.createElement('style');
    styleElement.textContent = `
      @import url('https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&display=swap');
      * { font-family: 'Inter', sans-serif; }
    `;
    clone.appendChild(styleElement);

    document.body.appendChild(clone);
    clone.getBoundingClientRect();
    await waitForImages(clone);

    const canvas = await html2canvas(clone, {
      scale: 2,
      useCORS: true,
      allowTaint: true,
      logging: false,
      backgroundColor: '#ffffff',
      imageTimeout: 0,
      onclone: (clonedDoc) => {
        const clonedElement = clonedDoc.body.querySelector('.certificate-download-container');
        if (clonedElement) {
          Array.from(clonedElement.querySelectorAll('*')).forEach((el) => {
            (el as HTMLElement).style.visibility = 'visible';
            (el as HTMLElement).style.display = getComputedStyle(el).display;
          });
        }
      },
    });

    const pdf = new jsPDF({
      orientation: 'landscape',
      unit: 'mm',
      format: 'a4',
    });

    const imgData = canvas.toDataURL('image/jpeg', 0.92);
    const pdfWidth = pdf.internal.pageSize.getWidth();
    const pdfHeight = pdf.internal.pageSize.getHeight();
    const margin = 5;
    const usableWidth = pdfWidth - 2 * margin;
    const usableHeight = pdfHeight - 2 * margin;

    const imgWidth = canvas.width;
    const imgHeight = canvas.height;
    const ratio = Math.min(usableWidth / imgWidth, usableHeight / imgHeight);

    const imgX = margin + (usableWidth - imgWidth * ratio) / 2;
    const imgY = margin + (usableHeight - imgHeight * ratio) / 2;

    pdf.addImage(imgData, 'JPEG', imgX, imgY, imgWidth * ratio, imgHeight * ratio);
    return pdf.output('blob');
  } catch (error) {
    console.error('Error generating certificate PDF blob:', error);
    return null;
  } finally {
    if (clone && clone.parentNode) {
      clone.parentNode.removeChild(clone);
    }
  }
};

export function getCertificatePdfFilename(certificate: Certificate): string {
  const recipientName = `${certificate.firstName}_${certificate.lastName}`.replace(/\s+/g, '_');
  const certification = certificate.certifiedFor.replace(/\s+/g, '_');
  return `${recipientName}_${certification}_Certificate.pdf`;
}

const PDF_CACHE_NAME = 'cypher-pinned-pdf-v1';

export async function cachePinnedPdfBlob(pdfIpfsHash: string, blob: Blob): Promise<void> {
  if (typeof window === 'undefined' || !('caches' in window) || !pdfIpfsHash) return;
  try {
    const { raw } = normalizeIPFSHash(pdfIpfsHash);
    const cache = await caches.open(PDF_CACHE_NAME);
    await cache.put(
      `https://cypher.local/pdf/${raw}`,
      new Response(blob, { headers: { 'Content-Type': 'application/pdf' } })
    );
  } catch {
    // Ignore cache storage errors
  }
}

async function getCachedPinnedPdfBlob(pdfIpfsHash: string): Promise<Blob | null> {
  if (typeof window === 'undefined' || !('caches' in window) || !pdfIpfsHash) return null;
  try {
    const { raw } = normalizeIPFSHash(pdfIpfsHash);
    const cache = await caches.open(PDF_CACHE_NAME);
    const match = await cache.match(`https://cypher.local/pdf/${raw}`);
    if (match) {
      const blob = await match.blob();
      if (blob.size > 0) return blob;
    }
  } catch {
    // Ignore cache read errors
  }
  return null;
}

async function fetchPinnedPdfBlob(pdfIpfsHash: string): Promise<Blob | null> {
  const localCached = await getCachedPinnedPdfBlob(pdfIpfsHash);
  if (localCached) return localCached;

  try {
    const { raw } = normalizeIPFSHash(pdfIpfsHash);
    for (const gateway of PDF_IPFS_GATEWAYS) {
      try {
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 50000);
        const response = await fetch(`${gateway}${raw}`, { signal: controller.signal });
        clearTimeout(timer);
        if (response.ok) {
          const blob = await response.blob();
          if (blob.size > 0) {
            void cachePinnedPdfBlob(raw, blob);
            return blob;
          }
        }
      } catch {
        // Try next IPFS gateway
      }
    }
  } catch {
    // Invalid hash
  }
  return null;
}

/**
 * Downloads the canonical IPFS-pinned PDF (matching the recorded SHA-256 byte-hash)
 * when available, falling back to client-side DOM-to-PDF rendering.
 */
export const downloadCertificateAsPDF = async (
  element: HTMLElement,
  certificate: Certificate
): Promise<boolean> => {
  try {
    let blob: Blob | null = null;
    if (certificate.pdfIpfsHash) {
      blob = await fetchPinnedPdfBlob(certificate.pdfIpfsHash);
    }
    if (!blob) {
      blob = await generateCertificatePDFBlob(element);
    }
    if (!blob) return false;

    const filename = getCertificatePdfFilename(certificate);
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
    return true;
  } catch (error) {
    console.error('Error downloading certificate PDF:', error);
    return false;
  }
};
