# Cypher — Blockchain Academic Certificate Issuance & Verification

**Cypher** is a decentralized web application for issuing, managing, and verifying tamper-proof digital certificates using **Ethereum (Sepolia)**, **IPFS (via Pinata)**, **AES-256-GCM encryption**, and **Merkle tree batching**.

---

## Live Deployment Links

| Service | URL / Address | Purpose |
| :--- | :--- | :--- |
| **Live Web App** | https://cypher-5n3a.vercel.app | Full application (Login, Dashboard, Minting Studio, Public Verify) |
| **Public Verification (No Login)** | https://cypher-5n3a.vercel.app/validate | Verify by CID, QR Webcam/Image, or Drag-and-Drop PDF |
| **Backend IPFS Proxy** | https://cypher-api-ndso.onrender.com/health | Express proxy for Pinata uploads & CORS-safe PDF retrieval |
| **Smart Contract (`CertVault`)** | `0xA03e6F1244478Dc02dAa57adD6D7e0956F24dA62` | Deployed on **Ethereum Sepolia** (`chainId: 0xaa36a7`) |

---

## Quick Start for Teammates (Using the Live Web App)

You do **not** need to clone or run the code locally just to use or demo Cypher on your laptop. Follow the steps below based on your role:

### A. For Verifiers / Employers / Evaluators (No Login, No MetaMask)
1. Open **https://cypher-5n3a.vercel.app/validate**.
2. Verify any certificate using **any one** of these 4 methods:
   - **Paste IPFS CID** (e.g., metadata CID) and click **Verify**.
   - **Scan QR (Webcam)** on a printed/screen certificate.
   - **Upload QR Image** (upload a screenshot or photo of the certificate).
   - **Drag & Drop Certificate PDF** into the dropzone to run an exact browser-side **SHA-256 byte-hash** tamper check.

### B. For Students / Recipients
1. Open **https://cypher-5n3a.vercel.app** and sign up / log in as a **Recipient** using the **same email address** entered when the certificate was issued.
2. View your credentials on the **Dashboard**, inspect details, share the verification link/QR, or click **Download PDF**.

### C. For Teammates Issuing or Revoking Certificates (First-Time Laptop Setup)
Because Cypher enforces authorization **on-chain** inside `CertVault.sol`, each issuer needs a MetaMask wallet on **Sepolia** with a little test ETH:

1. **Install MetaMask:** Add the [MetaMask browser extension](https://metamask.io/download/) to Chrome/Edge/Brave and create (or import) a wallet.
2. **Switch MetaMask to Sepolia:**
   - Click the **Network selector** (top-left of MetaMask) → enable **Show test networks** → select **Sepolia**.
3. **Get Your Wallet Authorized (One-Time):**
   - Copy your MetaMask public address (`0x...`) and ask the contract owner to authorize it on-chain:
     ```powershell
     node scripts/addAdmin.cjs
     ```
   - *(Note: The deployer address `0x85cb40e803e00eB007749Ee49f66a2E490B2e0ba` is already authorized as owner & admin.)*
4. **Get Free Sepolia Test ETH:**
   - Claim 0.05 SepoliaETH from the [Google Cloud Web3 Faucet](https://cloud.google.com/application/web3/faucet/ethereum/sepolia) or [Sepolia PoW Faucet](https://sepolia-faucet.pk910.de/).
5. **Log In & Issue Certificates:**
   - Open **https://cypher-5n3a.vercel.app/login** and sign up / log in with an **Issuer** account.
   - Go to **Generate Certificate**, click **Connect MetaMask**, and choose:
     - **Single Certificate:** Fill student & academic registry details, pick a template (`Classic`, `Modern`, `Minimalist`), keep **AES-256-GCM Encryption + SHA-256 Integrity** enabled, and click **Mint & Issue Certificate**.
     - **Bulk CSV / Excel:** Download the sample `.xlsx` template, upload a batch spreadsheet, and anchor the entire cohort in **1 single Merkle-root transaction** ($O(1)$ gas).
   - *(Tip: If Render's free backend was asleep, the first upload/download may take 20–40 seconds to wake up.)*

---

## Core Features & Enhancements

- **Role-Aware Access Control:** Separate **Recipient**, **Issuer**, and **Admin** portal routes, backed by smart-contract `onlyOwner` / `onlyAdmin` enforcement in [src/contracts/CertVault.sol](file:///d:/Deplicate/src/contracts/CertVault.sol).
- **Dual IPFS Pinning (JSON + PDF):** Pins both structured certificate metadata (`/api/pinJSON`) and the rendered QR-embedded PDF (`/api/pinFile`) to IPFS via Pinata, with a Render LRU cache and browser Cache API for reliable PDF downloads.
- **AES-256-GCM Encryption + SHA-256 Integrity:** Encrypts certificate metadata client-side using Web Crypto API before pinning to IPFS; embeds the decryption key inside the QR URL `#key=` fragment (never sent to HTTP servers).
- **Drag-and-Drop PDF Byte-Hash Verification:** Computes the exact `SHA-256` digest of a dropped PDF in-browser to detect even a 1-byte modification.
- **Strict Duplicate-Issuance Guard:** `CertVault.sol` blocks both duplicate IPFS CIDs (via `_normalizeIPFSHash`) and duplicate `(recipientName, courseName, universityOrderNumber)` combinations.
- **CSV / Excel Bulk Issuance + Merkle Root Batching:** Parses `.csv`/`.xlsx` files (`xlsx` + `zod`), pins certificates, builds a sorted-pair Keccak-256 Merkle tree, and anchors a single root via `issueBatchMerkleRoot`.
- **On-Chain Academic Registry & Revocation:** Stores `college`, `department`, `universityOrderNumber`, `universityOrderDate`, and `pdfIpfsHash`, and supports instant on-chain revocation (`revokeCertificate`).

---

## Technologies

| Technology | Purpose |
| :--- | :--- |
| React, TypeScript, Vite | Frontend SPA, type-safe components, and build tooling |
| Tailwind CSS & shadcn/ui | Styling and reusable UI primitives |
| Web Crypto API (`AES-256-GCM`, `SHA-256`) | Client-side metadata encryption and PDF byte-hash verification |
| `xlsx` & `zod` | Bulk CSV/Excel parsing, schema validation, and batch report export |
| `qrcode`, `jsqr`, `jspdf`, `html2canvas` | QR generation, multi-scale webcam/image scanning, and PDF export |
| Firebase Auth & Cloud Firestore | User roles and fast searchable certificate catalog |
| Express (`server/index.cjs`) | Backend proxy for Pinata uploads and CORS-safe `/api/ipfs/:cid` downloads |
| Solidity & Ethereum Sepolia | `CertVault` smart contract (`ethers.js` + MetaMask) |

---

## Architecture

```text
Issuer / Recipient / Verifier
               |
               v
       React + TypeScript (Vercel)
         /      |        \
        /       |         \ MetaMask + ethers.js
       v        v                   |
 Firebase   Express API (Render)    v
 Auth +     /api/pinJSON       CertVault.sol
 Firestore  /api/pinFile       Ethereum Sepolia
            /api/ipfs/:cid
                |
                v
          Pinata / IPFS
   (AES-256-GCM JSON + PDF Binary)
```

---

## Run Locally (For Developers)

### Requirements
- Node.js (v18+) and npm
- A Firebase project with Authentication (Email/Password) and Cloud Firestore enabled
- A Pinata account and API keys
- MetaMask browser extension

### 1. Configure Environment
```powershell
Copy-Item .env.example .env
```
Edit `.env` and fill in your Firebase keys, `VITE_CONTRACT_ADDRESS`, `VITE_RPC_URL` (e.g., `https://ethereum-sepolia-rpc.publicnode.com`), `VITE_CHAIN_ID=0xaa36a7`, `PINATA_API_KEY`, `PINATA_SECRET_API_KEY`, and `PRIVATE_KEY` (only needed for contract deployment/admin scripts).

> Keep `.env` private — never put `PRIVATE_KEY` or Pinata secret keys in `VITE_*` variables.

### 2. Install & Start
```powershell
npm.cmd install
npm.cmd run dev:full
```
- Frontend: `http://localhost:8080`
- Express API: `http://localhost:4000`

### 3. Build, Lint & Smart Contract Commands
```powershell
npm.cmd run build
npm.cmd run lint
npm.cmd run contract:compile
npm.cmd run contract:deploy
```
