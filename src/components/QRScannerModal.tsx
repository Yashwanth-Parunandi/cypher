import React, { useCallback, useEffect, useRef, useState } from 'react';
import jsQR from 'jsqr';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Camera, Upload, QrCode, AlertCircle, RefreshCw } from 'lucide-react';
import { decodeQRCodeFromImageFile, extractCertificatePayloadFromQR } from '@/lib/qrUtils';

interface QRScannerModalProps {
  open: boolean;
  initialMode?: 'camera' | 'upload';
  onOpenChange: (open: boolean) => void;
  onScanSuccess: (extractedHash: string, encryptionKey?: string) => void;
}

const QRScannerModal: React.FC<QRScannerModalProps> = ({
  open,
  initialMode = 'camera',
  onOpenChange,
  onScanSuccess,
}) => {
  const [mode, setMode] = useState<'camera' | 'upload'>(initialMode);
  const [cameraError, setCameraError] = useState<string | null>(null);
  const [isStartingCamera, setIsStartingCamera] = useState(false);
  const [uploadError, setUploadError] = useState<string | null>(null);
  const [isDecodingImage, setIsDecodingImage] = useState(false);

  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const rafRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (open) {
      setMode(initialMode);
      setCameraError(null);
      setUploadError(null);
    }
  }, [open, initialMode]);

  const stopCamera = useCallback(() => {
    if (rafRef.current !== null) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.srcObject = null;
    }
  }, []);

  const handleDecodedPayload = useCallback(
    (rawPayload: string) => {
      const { hash, encryptionKey } = extractCertificatePayloadFromQR(rawPayload);
      stopCamera();
      onOpenChange(false);
      onScanSuccess(hash, encryptionKey);
    },
    [onOpenChange, onScanSuccess, stopCamera]
  );

  const startCamera = useCallback(async () => {
    stopCamera();
    setCameraError(null);

    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
      setCameraError('Camera access is not supported in this browser. Please use the Image Upload tab.');
      return;
    }

    try {
      setIsStartingCamera(true);
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false,
      });

      streamRef.current = stream;
      const video = videoRef.current;
      if (!video) {
        stopCamera();
        return;
      }

      video.srcObject = stream;
      video.setAttribute('playsinline', 'true');
      await video.play();
      setIsStartingCamera(false);

      const scanFrame = () => {
        const currentVideo = videoRef.current;
        const canvas = canvasRef.current;
        if (!currentVideo || !canvas || !streamRef.current) return;

        if (currentVideo.readyState === currentVideo.HAVE_ENOUGH_DATA && currentVideo.videoWidth > 0) {
          canvas.width = currentVideo.videoWidth;
          canvas.height = currentVideo.videoHeight;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          if (ctx) {
            ctx.drawImage(currentVideo, 0, 0, canvas.width, canvas.height);
            const imageData = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const code = jsQR(imageData.data, imageData.width, imageData.height, {
              inversionAttempts: 'dontInvert',
            });

            if (code?.data) {
              try {
                handleDecodedPayload(code.data);
                return;
              } catch (parseErr: unknown) {
                const msg = parseErr instanceof Error ? parseErr.message : 'Scanned QR code does not contain a valid certificate hash.';
                setCameraError(msg);
              }
            }
          }
        }

        rafRef.current = requestAnimationFrame(scanFrame);
      };

      rafRef.current = requestAnimationFrame(scanFrame);
    } catch (err: unknown) {
      setIsStartingCamera(false);
      const errObj = err as { name?: string; message?: string };
      const message =
        errObj?.name === 'NotAllowedError'
          ? 'Camera permission was denied. Allow camera access or switch to Upload QR Image.'
          : errObj?.name === 'NotFoundError'
          ? 'No camera device was found on this system. Use Upload QR Image instead.'
          : errObj?.message || 'Could not start camera.';
      setCameraError(message);
    }
  }, [handleDecodedPayload, stopCamera]);

  useEffect(() => {
    if (open && mode === 'camera') {
      void startCamera();
    } else {
      stopCamera();
    }

    return () => {
      stopCamera();
    };
  }, [open, mode, startCamera, stopCamera]);

  const handleImageFile = async (file?: File | null) => {
    if (!file) return;
    setUploadError(null);
    setIsDecodingImage(true);

    try {
      const rawPayload = await decodeQRCodeFromImageFile(file);
      handleDecodedPayload(rawPayload);
    } catch (err: unknown) {
      setUploadError(err instanceof Error ? err.message : 'Could not decode a QR code from this image.');
    } finally {
      setIsDecodingImage(false);
      if (fileInputRef.current) {
        fileInputRef.current.value = '';
      }
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) stopCamera();
        onOpenChange(nextOpen);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <QrCode className="h-5 w-5 text-cypher-primary" />
            Scan Certificate QR Code
          </DialogTitle>
          <DialogDescription className="text-xs">
            Point your camera at the certificate QR code or upload a QR image/screenshot to verify immediately on-chain.
          </DialogDescription>
        </DialogHeader>

        <Tabs value={mode} onValueChange={(v) => setMode(v as 'camera' | 'upload')} className="w-full">
          <TabsList className="grid w-full grid-cols-2">
            <TabsTrigger value="camera" className="text-xs flex items-center gap-1.5">
              <Camera className="h-3.5 w-3.5" />
              Webcam Scanner
            </TabsTrigger>
            <TabsTrigger value="upload" className="text-xs flex items-center gap-1.5">
              <Upload className="h-3.5 w-3.5" />
              Upload QR Image
            </TabsTrigger>
          </TabsList>

          <TabsContent value="camera" className="mt-4 space-y-3">
            <div className="relative w-full aspect-video bg-slate-950 rounded-lg overflow-hidden border border-slate-800 flex items-center justify-center">
              <video
                ref={videoRef}
                muted
                playsInline
                className="w-full h-full object-cover"
              />
              <canvas ref={canvasRef} className="hidden" />

              {!cameraError && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                  <div className="w-40 h-40 border-2 border-blue-400/80 rounded-lg shadow-[0_0_0_9999px_rgba(0,0,0,0.35)]" />
                </div>
              )}

              {isStartingCamera && (
                <div className="absolute inset-0 bg-slate-950/75 flex flex-col items-center justify-center text-white text-xs gap-2">
                  <span className="animate-spin h-5 w-5 border-2 border-white border-t-transparent rounded-full" />
                  Starting camera...
                </div>
              )}
            </div>

            {cameraError ? (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <div className="flex-1 space-y-2">
                  <p>{cameraError}</p>
                  <Button
                    type="button"
                    size="sm"
                    variant="outline"
                    onClick={() => void startCamera()}
                    className="h-7 text-xs bg-white"
                  >
                    <RefreshCw className="h-3 w-3 mr-1" />
                    Retry Camera
                  </Button>
                </div>
              </div>
            ) : (
              <p className="text-[11px] text-center text-gray-500">
                Hold the certificate QR code steady inside the frame. Verification starts automatically upon detection.
              </p>
            )}
          </TabsContent>

          <TabsContent value="upload" className="mt-4 space-y-3">
            <div
              onDragOver={(e) => e.preventDefault()}
              onDrop={(e) => {
                e.preventDefault();
                const droppedFile = e.dataTransfer.files?.[0];
                void handleImageFile(droppedFile);
              }}
              className="border-2 border-dashed border-slate-300 hover:border-blue-400 rounded-xl p-8 text-center bg-slate-50 transition-colors"
            >
              <Upload className="h-8 w-8 text-blue-600 mx-auto mb-2" />
              <p className="text-sm font-medium text-gray-800">
                Drop a QR code image or certificate screenshot
              </p>
              <p className="text-xs text-gray-500 mt-1 mb-4">
                Supports PNG, JPG, JPEG, WEBP
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                className="hidden"
                onChange={(e) => void handleImageFile(e.target.files?.[0])}
              />
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={isDecodingImage}
                onClick={() => fileInputRef.current?.click()}
              >
                {isDecodingImage ? 'Scanning Image...' : 'Choose Image File'}
              </Button>
            </div>

            {uploadError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-red-800 text-xs flex items-start gap-2">
                <AlertCircle className="h-4 w-4 flex-shrink-0 mt-0.5" />
                <span>{uploadError}</span>
              </div>
            )}
          </TabsContent>
        </Tabs>
      </DialogContent>
    </Dialog>
  );
};

export default QRScannerModal;
