#!/usr/bin/env node
/*
  Simple API server exposing POST /api/pinJSON
  - Reads Pinata credentials from environment variables:
      PINATA_API_KEY, PINATA_SECRET_API_KEY
    Fallbacks:
      VITE_PINATA_API_KEY, VITE_PINATA_SECRET_API_KEY
  - PORT env to set port (default 4000)
*/

const express = require('express');
const cors = require('cors');
const dotenv = require('dotenv');
const axios = require('axios');
const multer = require('multer');

// Load env from project root
dotenv.config();

const app = express();
const PORT = Number(process.env.PORT) || 4000;
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Middlewares
const allowedOrigins = process.env.ALLOWED_ORIGINS
  ? process.env.ALLOWED_ORIGINS.split(',').map((origin) => origin.trim()).filter(Boolean)
  : [];

app.use(
  cors({
    origin: (origin, callback) => {
      if (!origin || allowedOrigins.length === 0 || allowedOrigins.includes(origin)) {
        callback(null, true);
      } else {
        callback(new Error(`Origin ${origin} not allowed by CORS`));
      }
    },
  })
);
app.use(express.json({ limit: '5mb' }));

const PINATA_API_KEY = process.env.PINATA_API_KEY || process.env.VITE_PINATA_API_KEY;
const PINATA_SECRET_API_KEY = process.env.PINATA_SECRET_API_KEY || process.env.VITE_PINATA_SECRET_API_KEY;

// Small in-memory LRU cache (max 25 files) so newly pinned PDFs download instantly without hitting gateway rate limits
const pdfCache = new Map();
function setPdfCache(cid, buffer, contentType = 'application/pdf') {
  if (!cid || !buffer || buffer.length > 5 * 1024 * 1024) return;
  if (pdfCache.has(cid)) pdfCache.delete(cid);
  pdfCache.set(cid, { buffer, contentType });
  if (pdfCache.size > 25) {
    const oldestKey = pdfCache.keys().next().value;
    if (oldestKey) pdfCache.delete(oldestKey);
  }
}

if (!PINATA_API_KEY || !PINATA_SECRET_API_KEY) {
  console.warn('[WARN] Pinata API keys are not set. Set PINATA_API_KEY and PINATA_SECRET_API_KEY in your .env');
}

app.get('/health', (_req, res) => {
  res.json({ status: 'ok' });
});

// POST /api/pinJSON -> { data: any, options?: object }
app.post('/api/pinJSON', async (req, res) => {
  try {
    if (!PINATA_API_KEY || !PINATA_SECRET_API_KEY) {
      return res.status(500).json({ error: 'Server not configured with Pinata credentials' });
    }

    const { data, options } = req.body || {};
    if (typeof data === 'undefined') {
      return res.status(400).json({ error: 'Missing "data" in request body' });
    }

    const resp = await axios.post(
      'https://api.pinata.cloud/pinning/pinJSONToIPFS',
      {
        pinataContent: data,
        ...(options ? { pinataOptions: options } : {}),
      },
      {
        headers: {
          'Content-Type': 'application/json',
          pinata_api_key: PINATA_API_KEY,
          pinata_secret_api_key: PINATA_SECRET_API_KEY,
        },
        timeout: 60_000,
      }
    );

    // pinata returns IpfsHash
    const { IpfsHash, PinSize, Timestamp } = resp.data || {};
    return res.json({ hash: IpfsHash, size: PinSize, timestamp: Timestamp });
  } catch (err) {
    console.error('Failed to pin JSON:', err?.response?.data || err?.message || err);
    const status = err?.response?.status || 500;
    const payload = err?.response?.data || { error: 'Failed to pin JSON' };
    return res.status(status).json(payload);
  }
});

// POST /api/pinFile -> multipart/form-data with field "file"
app.post('/api/pinFile', upload.single('file'), async (req, res) => {
  try {
    if (!PINATA_API_KEY || !PINATA_SECRET_API_KEY) {
      return res.status(500).json({ error: 'Server not configured with Pinata credentials' });
    }

    if (!req.file) {
      return res.status(400).json({ error: 'Missing "file" in multipart form-data' });
    }

    const formData = new FormData();
    const blob = new Blob([req.file.buffer], {
      type: req.file.mimetype || 'application/pdf',
    });
    formData.append('file', blob, req.file.originalname || 'certificate.pdf');
    formData.append(
      'pinataMetadata',
      JSON.stringify({
        name: req.file.originalname || `Certificate-${Date.now()}.pdf`,
      })
    );

    const response = await fetch('https://api.pinata.cloud/pinning/pinFileToIPFS', {
      method: 'POST',
      headers: {
        pinata_api_key: PINATA_API_KEY,
        pinata_secret_api_key: PINATA_SECRET_API_KEY,
      },
      body: formData,
    });

    const data = await response.json();
    if (!response.ok) {
      return res.status(response.status).json(data || { error: 'Failed to pin file to Pinata' });
    }

    setPdfCache(data.IpfsHash, req.file.buffer, req.file.mimetype || 'application/pdf');

    return res.json({
      hash: data.IpfsHash,
      size: data.PinSize,
      timestamp: data.Timestamp,
    });
  } catch (err) {
    console.error('Failed to pin file:', err?.message || err);
    return res.status(500).json({ error: err?.message || 'Failed to pin file' });
  }
});

// GET /api/ipfs/:cid -> proxy binary/PDF fetch from IPFS gateways without browser CORS/rate-limit issues
app.get('/api/ipfs/:cid', async (req, res) => {
  const cid = String(req.params.cid || '').replace(/[^a-zA-Z0-9]/g, '');
  if (!cid) {
    return res.status(400).json({ error: 'Invalid IPFS CID' });
  }

  const cached = pdfCache.get(cid);
  if (cached) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
    return res.send(cached.buffer);
  }

  const gateways = [
    `https://gateway.pinata.cloud/ipfs/${cid}`,
    `https://w3s.link/ipfs/${cid}`,
    `https://flk-ipfs.xyz/ipfs/${cid}`,
    `https://ipfs.filebase.io/ipfs/${cid}`,
    `https://ipfs.io/ipfs/${cid}`,
    `https://dweb.link/ipfs/${cid}`,
  ];

  for (const url of gateways) {
    try {
      const response = await axios.get(url, {
        responseType: 'arraybuffer',
        timeout: 15_000,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; CypherCertVault/1.0)',
          Accept: 'application/pdf,application/octet-stream,*/*',
        },
      });
      if (response.status >= 200 && response.status < 300 && response.data) {
        const buffer = Buffer.from(response.data);
        const contentType = response.headers['content-type'] || 'application/pdf';
        setPdfCache(cid, buffer, contentType);
        res.setHeader('Content-Type', contentType);
        res.setHeader('Cache-Control', 'public, max-age=31536000, immutable');
        return res.send(buffer);
      }
    } catch {
      // Try next gateway
    }
  }

  return res.status(502).json({ error: 'Failed to retrieve file from IPFS gateways' });
});

app.listen(PORT, () => {
  console.log(`API server listening on http://localhost:${PORT}`);
});
