# 💸 CPE33 Payment & Treasury System

![Vercel](https://img.shields.io/badge/hosted%20on-Vercel-black?logo=vercel)
![Firebase](https://img.shields.io/badge/backend-Firebase-FFCA28?logo=firebase&logoColor=black)
![Cloudinary](https://img.shields.io/badge/images-Cloudinary-3448C5?logo=cloudinary)
![Node](https://img.shields.io/badge/runtime-Node.js-339933?logo=node.js&logoColor=white)
![Vercel Limits](https://img.shields.io/badge/Vercel%20Functions-11%2F12-brightgreen)

A modern, high-security **Class Dues (ค่าสาขา) Ledger & Event Treasury System** built for **CPE33** computer engineering students at Naresuan University.

The system features a **Modern Dark & White Dual-Theme UI** (with 1-click theme switching and zero-FOUC persistence), flexible student payment modes (Full, Installment, Multi-Month Payoff), automatic **late-payment interest** (1 THB/day, max 5 THB), live cohort completion tracking, **Pinned Cohort Announcements**, **Student Roster & Admin Handover Management UI**, **SHA-256 Duplicate Slip Warnings**, redesigned **Event Treasury Analytics Charts & Printable Reports**, a **Fast-Approval Slip Review Engine** with quick-pick rejection chips, a **Student Detail Drawer**, multi-receipt lightbox viewing, and immutable server-side audit logging.

Built for 24/7 operation on **Vercel** (strictly 11 Serverless Functions under the 12-function Hobby limit), **Firebase** (Auth + Firestore with 1-doc persistent caches & zero idle polling to preserve the Spark 50k/day quota), **PWA manifest**, and **Cloudinary** (Signed Image Storage).

---

## ✨ Key Features

### 🎨 1. Modern Dark & White Dual-Theme UI
- **Obsidian Dark & Crisp White Modes**: Cohesive modern styling across every admin and student page using CSS `color-scheme` + `light-dark()` tokens with automatic system preference detection.
- **1-Click Theme Switcher**: Persistent Light/Dark toggle button in the navigation header on all pages, synced across open browser tabs via `localStorage` + `storage` events.
- **Zero-FOUC & CSP-Compliant**: Synchronous `theme-init.js` applies saved preferences before first paint without requiring `'unsafe-inline'` scripts.
- **Adaptive Components**: Bank account & PromptPay QR card, status badges, modals, charts, and lightbox canvases automatically adjust for high readability in both dark and light modes.

### 💳 2. Monthly Dues & Flexible Student Payments ("ค่าสาขา")
- 🔵 **Option 1: จ่ายเต็มเดือนนี้ (Pay Full for This Month)** — Pay the exact dues for the selected month.
- 🟠 **Option 2: ผ่อนจ่ายเดือนนี้ (Installment for This Month)** — Enter a custom partial payment amount (e.g. 30.00 THB out of 60.00 THB) with dynamic remaining balance calculation.
- 🟣 **Option 3: จ่ายเหมาทุกเดือน (Pay All Unpaid Months at Once)** — Automatically sums all unpaid/remaining balances across all open months (e.g. 60 + 60 + 30 = 150.00 THB) for single-slip debt payoff.
- 📱 **Official K PLUS Joint Thai QR Payment**: Embedded KBank PromptPay QR code for the 3-student joint account (`xxx-x-x5805-x`) with 1-click QR image download and account number copy.
- 📊 **Auto-Cascading Ledger**: When an admin approves a slip using the admin-verified amount, backend transactions sequentially allocate funds to close out the **oldest unpaid balances first** and record full multi-month allocations for accurate reversals.
- 📈 **Live Cohort Progress Bar (`/stats`)**: Real-time multi-segment progress bar (Paid / Pending / Partial / Unpaid) powered by `/api/events/list?action=batch-progress`, counting all active students in the roster (excluding terminated accounts) with a per-month selector dropdown and automatic Firestore count self-healing.

### 📊 3. Redesigned Event Treasury Analytics ("คลังเงินกิจกรรม")
- **3 KPI Summary Cards**: Clean overview of **Total Income (รายรับทั้งหมด)**, **Total Expense (รายจ่ายทั้งหมด)**, and **Net Balance (ยอดคงเหลือสุทธิ)** with cashflow share badges and transaction counts.
- **Ring Cashflow Chart**: Thin-ring SVG donut chart visualizing remaining balance vs. spent ratio with a structured Baht legend.
- **Horizontal Breakdown Bar Charts**:
  - **Events Overview** (Admin & Student): Compares Income vs. Expense side-by-side across Monthly Dues and top events.
  - **Event Detail** (Admin): Highlights the highest-value income and expense items within the selected event.

### ⚡ 4. Fast-Approval Mode for Admins (⚡ โหมดตรวจสลิปด่วน)
- **Sequential Review Modal**: Rapidly review all pending payment slips one-by-one without page reloads (enumerates every individual pending slip across all months in `"ALL"` mode).
- **Verified Amount & Partial Payment Context**: Displays student-declared amount, month target, and prior partial payment/remaining balance alongside the admin-verified amount input.
- **Zoomable & Rotatable Slip Canvas**: 90° rotation, 50%–300% zoom with scrollable inspection, full-tab link, and loading fade between slips.
- **Desktop & Mobile Optimized**:
  - **Keyboard Shortcuts**: <kbd>Enter</kbd> to Approve, <kbd>Del</kbd> to Reject, <kbd>←</kbd> / <kbd>→</kbd> to navigate, <kbd>R</kbd> to rotate slip, and <kbd>Esc</kbd> to close.
  - **Mobile Touch Gestures**: Swipe left/right on the slip canvas to flip between pending slips.
- **Instant Queue & Background Sync**: Approving or rejecting immediately advances to the next slip and refreshes the dashboard in the background.

### 🧾 5. Multi-Photo Receipts & Interactive Lightbox Viewer
- **Multi-Receipt Attachments**: Admins can attach multiple receipts (JPG/PNG/WEBP up to 10MB) per income or expense transaction via drag & drop, with automatic Cloudinary cleanup on deletion/edit.
- **Interactive Lightbox (`/admin/event-detail.html` & `/logined/events.html`)**: Includes ↺/↻ 90° rotation, ➕/➖ zoom (50%–300%), thumbnail strip navigation, full-resolution tab link, keyboard shortcuts, and mobile swipe gestures.

### 🛡️ 6. Admin Dashboard, Filters & Exports
- **"จ่ายทุกเดือน (รวมทุกเดือน)" & Per-Month Views**: Review combined summaries or scope actions to a specific billing month.
- **Live Filter Buttons**: Instant filtering by **All (ทั้งหมด)**, **Pending (รอตรวจสอบ)**, **Paid (จ่ายแล้ว)**, **Installment (ผ่อนจ่าย)**, and **Unpaid (ยังไม่จ่าย)**.
- **Month-Scoped Status Controls**: Override student status (`normal`, `partial`, `unpaid`, `termination`) accurately scoped to the selected month (or `ALL`) with immutable `/auditLog` entries.
- **📋 1-Click Unpaid Reminder Copier**: Formats a ready-to-paste announcement message with unpaid student IDs, names, and payment link for LINE OpenChat or Discord.
- **📥 Client-Side CSV Export**: Instant UTF-8 BOM CSV exports on both the Admin Dashboard and Event Detail page.

### ⚡ 7. Vercel Serverless Architecture & 24/7 Quota Protection
- Strictly optimized to **11 Serverless Functions** (safely below Vercel's 12-function Hobby tier threshold).
- **24/7 Firestore Spark Quota Protection**: Zero idle `setInterval` background polling on admin pages, persistent 1-doc Firestore summary caches (`settings/batchProgressCache`, `settings/eventsCache`) with dirty-flag invalidation (`settings/statsMeta`), 15-minute server-side roster/admin caches, and shared `sessionStorage` caches across student & admin views.

---

## ⌨️ Keyboard & Gesture Shortcuts Guide

### ⚡ Fast-Approval Mode (`/admin/dashboard.html`)
| Input | Action |
|---|---|
| <kbd>Enter</kbd> | **Approve** current slip (using the amount in the verified amount input) |
| <kbd>Del</kbd> | **Reject** current slip (prompts confirmation, deletes slip, and notifies student) |
| <kbd>←</kbd> / <kbd>→</kbd> | **Navigate** to previous / next pending slip |
| <kbd>R</kbd> | **Rotate** slip 90° clockwise |
| <kbd>Esc</kbd> | **Close** Fast Review mode |
| **Swipe Left / Right** | *(Mobile)* Flip between pending slips |

### 🖼️ Receipt Lightbox Viewer (`/admin/event-detail.html` & `/logined/events.html`)
| Input | Action |
|---|---|
| <kbd>←</kbd> / <kbd>→</kbd> | **Previous / Next** receipt photo |
| <kbd>R</kbd> | **Rotate** 90° clockwise |
| <kbd>+</kbd> / <kbd>-</kbd> | **Zoom in / out** (50% – 300%) |
| <kbd>Esc</kbd> | **Close** Lightbox viewer |
| **Swipe Left / Right** | *(Mobile)* Cycle between receipt photos |

---

## 🙋 User Workflows

### 🎓 Student Workflow
```
[Google Sign In (@nu.ac.th)] ──▶ [Roster Verification] ──▶ [Choose Payment Option]
                                                                  │
                                 ┌────────────────────────────────┴────────────────────────────────┐
                                 ▼                                 ▼                               ▼
                          [Option 1: Full]              [Option 2: Installment]          [Option 3: Pay All]
                                 │                                 │                               │
                                 └─────────────────────────────────┬───────────────────────────────┘
                                                                   ▼
                                                       [Signed Cloudinary Upload]
                                                                   ▼
                                                       [Submit Pending Slip]
                                                                   ▼
                                                       [Track Status on /stats]
```

### 🛡️ Admin Workflow
```
[Admin Authentication] ──▶ [Dues Month Management] ──▶ [⚡ Fast Review Mode (Enter/Del/Swipe)]
                                                                │
                                                                ├─▶ [Auto-Cascading Ledger Allocation]
                                                                │
                                                                └─▶ [Event Treasury (Multi-Receipts)]
```

---

## 🧠 System Architecture

```
┌─────────────────────────────────────────────────────────────────┐
│                    Browser (Student / Admin)                    │
└────────────────────────────────┬────────────────────────────────┘
                                 │ HTTPS
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│              Vercel Edge (Static HTML/CSS/JS Assets)            │
└────────────────────────────────┬────────────────────────────────┘
                                 │ /api/*
                                 ▼
┌─────────────────────────────────────────────────────────────────┐
│            Vercel Serverless Functions (Node.js - 10/12)        │
│                                                                 │
│  - submit-slip.js      - sign-upload.js      - mint-session.js │
│  - approve-slip.js     - delete-slip.js     - list-data.js    │
│  - create-month.js     - set-status.js                          │
│  - events-api.js       - events/list.js                         │
└────────────────┬────────────────────────────────┬───────────────┘
                 │                                │
                 ▼                                ▼
┌─────────────────────────────────┐  ┌────────────────────────────┐
│      Firebase Admin SDK         │  │     Cloudinary API         │
│  (Firestore + Custom Token Auth)│  │ (Signed Slips & Receipts)  │
└─────────────────────────────────┘  └────────────────────────────┘
```

---

## 📂 API Reference (Serverless Functions)

All endpoints reside in `/api` and strictly comply with Vercel serverless bounds:

| Endpoint | Method | Role | Description |
|---|---|---|---|
| `/api/mint-session` | `POST` | Public | Validates `@nu.ac.th` Google token & mints custom Firebase auth session |
| `/api/sign-upload` | `POST` | Student | Issues signed Cloudinary upload ticket for `slips/{nuid}/{monthId}/...` |
| `/api/submit-slip` | `POST` | Student | Submits pending slip with `paymentMode` (`full`, `installment`, `all`) & `amountPaid` |
| `/api/admin/approve-slip` | `POST` | Admin | Approves slip using admin-verified amount and executes **Auto-Cascading Fund Allocation** across months |
| `/api/admin/delete-slip` | `POST` | Admin | Deletes Cloudinary slip and precisely reverses multi-month allocations |
| `/api/admin/list-data` | `POST` | Admin | Fetches roster, billing months, and per-student monthly ledgers |
| `/api/admin/set-status` | `POST` | Admin | Overrides student status (`normal`, `partial`, `unpaid`, `termination`) scoped to selected month or `ALL` |
| `/api/admin/create-month` | `POST` | Admin | Creates, updates, or deletes a billing month definition |
| `/api/admin/events-api` | `GET`/`POST`/`PUT`/`DELETE` | Admin | Manages events, transactions, signed upload tickets, and receipt attachments |
| `/api/admin/manage` | `GET`/`POST` | Admin | Manages student roster (CRUD), admin handover allowlist, and pinned cohort announcements |
| `/api/events/list` | `GET` | Authenticated | Returns event treasury summaries (`default`), live cohort progress (`?action=batch-progress`), or pinned announcement (`?action=announcement`) |

---

## 🔒 Security & Threat Model

| Threat | Security Mitigation |
|---|---|
| **Student Impersonation** | Google OAuth (`@nu.ac.th`) strictly enforced; Firebase Auth custom token binds `auth.uid == nuid`. |
| **Direct Firestore Exploits** | `firestore.rules` blocks **all** client-side writes to `payments/*`, `users/*`, `admins/*`, `events/*`. |
| **Fake Slip Uploads** | `submit-slip.js` validates asset existence directly via Cloudinary Admin API server-side. |
| **Unsigned Asset Overwrites** | `sign-upload.js` and `events-api.js` sign `overwrite:false` and scope paths strictly. |
| **Admin Route Bypass** | Every `/api/admin/*` endpoint independently verifies Firebase ID Token + Admin Whitelist server-side. |
| **XSS Prevention** | User inputs and filenames sanitized (`replace(/[<>"'&]/g, "")`) before Firestore persistence. |
| **Audit Loss** | Immutable audit log written to `/auditLog` for all administrative actions. |

---

## ⚙️ Setup & Deployment

### 1. Prerequisites
- Node.js (v18+ LTS)
- Vercel CLI (`npm install -g vercel`)
- Firebase Project with Firestore and Google Sign-In enabled
- Cloudinary Account

### 2. Environment Variables (`.env`)
```env
ADMIN_EMAILS=admin1@nu.ac.th,admin2@nu.ac.th
FIREBASE_SERVICE_ACCOUNT_BASE64=<base64-encoded Firebase service account JSON>
CLOUDINARY_API_KEY=<Cloudinary API key>
CLOUDINARY_API_SECRET=<Cloudinary API secret>
```

### 3. Deploy Firestore Security Rules
```bash
firebase deploy --only firestore:rules
```

### 4. Local Development & Production Deployment
```bash
# Run locally with Vercel CLI
vercel dev

# Deploy to production
vercel --prod
```

---

## 📄 License

Developed for **CPE33 Class Dues & Treasury Management** at Naresuan University.
