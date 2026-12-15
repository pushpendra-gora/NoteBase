<div align="center">

<img src="./public/logo.png" alt="NoteBase Logo" width="110" height="110" />

# NoteBase

**Academic Notes, PYQs, Presentations, Spreadsheets & Video Lectures Portal — Web PWA + Desktop `.exe` + Native Android Apps**

[![Next.js](https://img.shields.io/badge/Next.js-15-000000?style=for-the-badge&logo=next.js&logoColor=white)](https://nextjs.org/)
[![React](https://img.shields.io/badge/React-19-149ECA?style=for-the-badge&logo=react&logoColor=white)](https://react.dev/)
[![TypeScript](https://img.shields.io/badge/TypeScript-5-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Tailwind CSS](https://img.shields.io/badge/Tailwind_CSS-3.4-06B6D4?style=for-the-badge&logo=tailwindcss&logoColor=white)](https://tailwindcss.com/)
[![Supabase](https://img.shields.io/badge/Supabase-PostgreSQL-3ECF8E?style=for-the-badge&logo=supabase&logoColor=white)](https://supabase.com/)
[![Google Drive](https://img.shields.io/badge/Storage-Google_Drive-4285F4?style=for-the-badge&logo=googledrive&logoColor=white)](#zero-bandwidth-google-drive-architecture)
[![Android](https://img.shields.io/badge/Android-Student_%26_Coordinator_APKs-3DDC84?style=for-the-badge&logo=android&logoColor=white)](#android-apps-apk-download)
[![Windows](https://img.shields.io/badge/Windows-Student_%26_Coordinator_EXE-0078D6?style=for-the-badge&logo=windows&logoColor=white)](#windows-desktop-apps-exe-download)

<p>
  <a href="https://notebase-sigma.vercel.app/">Live Web Portal</a> •
  <a href="#android-apps-apk-download">Download Android APKs</a> •
  <a href="#windows-desktop-apps-exe-download">Download Windows EXEs</a> •
  <a href="./detailsfull.md">Full Documentation &amp; User Guide</a> •
  <a href="#local-setup-guide">Setup Guide</a>
</p>

</div>

---

## Overview

**NoteBase** is a full-stack academic resource management platform built for engineering colleges. It provides instant open access to organized **Notes**, **Previous Year Questions (PYQs)**, and **Video Lectures** across academic years, branch/groups, semesters, and subjects — paired with role-based **Coordinator** and **Admin** portals, **500 MB direct-to-Drive chunked uploads**, **offline PWA/IndexedDB caching**, and dedicated **Android apps**.

> **Deep-Dive Documentation:** Read [detailsfull.md](./detailsfull.md) for a complete feature-by-feature breakdown, database schema, security model, API reference, and step-by-step usage guides for Students, Coordinators, and Admins.

---

## Android Apps (APK Download)

Install the dedicated Android apps directly on your phone — both flavors can be installed side by side:

| App | Flavor ID | Target Portal | Download |
| :--- | :--- | :--- | :--- |
| **NoteBase (Student)** | `com.notebase.student` (`v1.1.0`) | Student Portal (`/`) with native hardware PDF viewer & unlimited offline cache | [**Download Student APK**](https://github.com/pushpendra-gora/NoteBase/raw/main/NoteBase-Student.apk) |
| **NoteBase Coordinator** | `com.notebase.coordinator` (`v1.0.0`) | Coordinator Portal (`/coordinator`) with mobile file chooser & direct uploads | [**Download Coordinator APK**](https://github.com/pushpendra-gora/NoteBase/raw/main/NoteBase-Coordinator.apk) |

---

## Windows Desktop Apps (EXE Download)

Install **NoteBase** directly on Windows 10/11 laptops as standalone desktop apps (with Start Menu & Desktop shortcuts, isolated profiles, and clean uninstaller):

| App | Version | Target Portal | Download |
| :--- | :--- | :--- | :--- |
| **NoteBase (Student)** | `v1.1.0` (`Windows x64/x86`) | Standalone Student Portal (`/`) desktop app with offline cache & dark mode | [**Download Student EXE**](https://github.com/pushpendra-gora/NoteBase/raw/main/desktop-installers/NoteBase-Student-Setup.exe) |
| **NoteBase Coordinator** | `v1.0.0` (`Windows x64/x86`) | Standalone Coordinator Portal (`/coordinator`) desktop app for fast laptop uploads | [**Download Coordinator EXE**](https://github.com/pushpendra-gora/NoteBase/raw/main/desktop-installers/NoteBase-Coordinator-Setup.exe) |

---

## Key Features

### Student Portal (`/`, `/results`)
- **No-Login Cascading Finder:** Filter quickly by **Year** (`1st Year`–`4th Year`) &rarr; **Branch / 1st-Year Group** (`ABCD Group`, `EFGH Group`, or 7 Engineering Branches) &rarr; **Semester** (`Semester 1`–`8`) &rarr; **Type** (`Notes`, `PYQ`, `Lectures`), with client-side filter memory.
- **Lazy Subject-Wise Browsing:** Horizontal subject strip fetches documents per subject on demand with live filename search.
- **Universal Inline Previewer & Pure Black Dark Mode:** View **PDFs** (Drive preview on web / native Android `PdfRenderer`), **Images** (`100%–300%` pinch/zoom), **PowerPoint (`.pptx`, `.ppt`)**, **Excel (`.xlsx`, `.xls`, `.csv` interactive table)**, **Text (`.txt` reader)**, **Sandboxed HTML notes**, and **YouTube lectures**. Click the **NoteBase Logo** anywhere to toggle between **White** and **Pure Black Dark Mode**.
- **Offline Support & Issue Reporting:** PWA shell + IndexedDB/native disk caching automatically reconciles deleted server files, plus a built-in Student Issue form (`POST /api/student-issues`).

### Coordinator Portal (`/coordinator`, `/coordinator/dashboard`)
- **Scoped Authentication:** Year + Branch password login with `scrypt` hashes, signed `HttpOnly` cookies, DB session revocation (`jti`), **1-hour sliding idle timeout**, and **15-minute lockout** after 3 wrong attempts.
- **500 MB Direct Uploads & Lectures:** Chunked **8 MB** browser-to-Drive uploads with live MB/s progress, automatic Drive cleanup rollback on DB failure, and validated Video/YouTube URL submissions.
- **Content & Curriculum Management:** Manage Notes, PYQs, Lectures, and semester Subjects, change password, and submit/track issues with Admin.

### Admin Portal (`/admin`)
- **Academic Dashboard & Analytics:** Live counts by resource type and academic year backed by cached `material_counts` summaries.
- **Coordinator & Audit Control:** Full Coordinator CRUD (create, edit, activate/deactivate, password reset) plus **Coordinator Login Logs** viewer and date-range log cleanup.
- **All Materials & Issue Resolution:** Cross-year/cross-branch paginated material explorer with bulk download/delete, plus dedicated **Coordinator Issues** and **Students Issues** resolution panels.
- **Multi-Drive Vault Management:** Register multiple Google Drive Apps Script vaults server-side, test connections, switch active upload drives anytime without exposing webhook URLs, and monitor Supabase health.

---

## Zero-Bandwidth Google Drive Architecture

To bypass serverless payload caps cleanly and store large study packs without server egress bottlenecks:

```text
Browser / Android App
   ├──► 1. POST /api/upload-drive (initResumable) ──► Google Apps Script ──► Google Drive Resumable Session
   ├──► 2. Direct 8 MB PUT Chunks (up to 500 MB) ─────────────────────────► Google Drive (Zero Server Bandwidth)
   └──► 3. POST /api/upload-drive (finalizeUpload) + POST /api/documents ──► Supabase Metadata (+ Auto Rollback if DB fails)
```

- **Supported Upload Formats:** `.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.html`, `.htm`, `.pptx`, `.ppt`, `.xlsx`, `.xls`, `.csv`, `.txt` (up to `500 MB`; HTML notes capped at `5 MB`).
- **Atomic Consistency:** If metadata insertion fails after a Drive upload, the client triggers `DELETE /api/upload-drive` so orphaned files are removed automatically.

---

## Tech Stack

| Layer | Technology |
| :--- | :--- |
| **Frontend** | Next.js `15` (App Router), React `19`, TypeScript, Tailwind CSS, Lucide Icons |
| **Database** | Supabase PostgreSQL (`@supabase/supabase-js`) |
| **File Storage** | Google Drive v3 Resumable Uploads via Google Apps Script Web Apps |
| **Security & Auth** | Next.js Edge Middleware, `scrypt` password hashing, HMAC-SHA256 `HttpOnly` cookies, SSRF/CSRF & URL safety guards, per-IP rate limiting |
| **Offline & PWA** | Service Worker (`public/sw.js`) + IndexedDB snapshot/asset store |
| **Mobile** | Native Android Java app (`minSdk 24`, `targetSdk 35`) with hardware `PdfRenderer` & unlimited offline disk cache |

---

## Project Structure

```text
NoteBase/
├── src/
│   ├── app/
│   │   ├── page.tsx                    # Student cascading finder home
│   │   ├── results/page.tsx            # Subject explorer, inline previews & offline sync
│   │   ├── coordinator/                # Coordinator login & scoped dashboard
│   │   ├── admin/                      # Super Admin portal & Drive vault controls
│   │   └── api/                        # 14 REST API route handlers
│   ├── components/                     # PdfPreviewModal, AdminIssuesPanel, PortalAboutMenu, UploadProgressBar, SW registrar
│   ├── data/notesData.ts               # Years, Groups, Branches & Semester mappings
│   ├── lib/                            # Server auth, Drive vault routing, counters, offlineCache, urlSafety, fileValidation
│   └── middleware.ts                   # Edge HMAC + DB session verification for coordinator dashboard
├── android-app/                        # Gradle multi-flavor Android app (student + coordinator + admin)
├── desktop-win/                        # Windows standalone desktop launcher & GUI installer builder
├── desktop-installers/                 # Compiled Windows Setup .exe installers (Student, Coordinator, Admin)
├── public/                             # Logo assets & Service Worker (sw.js)
├── supabase-schema.sql                 # Database tables, indexes & optional strict RLS policies
├── detailsfull.md                      # Complete technical documentation & user guide
└── .env.example                        # Environment variable template
```

---

## Local Setup Guide

### 1. Clone & Install Dependencies

```bash
git clone https://github.com/pushpendra-gora/NoteBase.git
cd NoteBase
npm install
```

### 2. Configure Environment Variables

Copy `.env.example` to `.env.local` and fill in your credentials:

```bash
cp .env.example .env.local
```

```env
# Supabase (Public Client)
NEXT_PUBLIC_SUPABASE_URL=https://your-project-id.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key

# Server-Only Secrets (Never prefix with NEXT_PUBLIC_)
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key
ADMIN_SESSION_SECRET=long-random-hex-secret-at-least-32-chars
ADMIN_DEFAULT_ID=admin
ADMIN_DEFAULT_PASSWORD=your-strong-password

# Optional Initial Google Drive Vault (Also configurable from Admin -> Statistics)
GOOGLE_DRIVE_WEBHOOK_URL=https://script.google.com/macros/s/your-deployment-id/exec
GOOGLE_DRIVE_FOLDER_ID=your-google-drive-folder-id

# Optional Telegram Admin Login Notifications
TELEGRAM_BOT_TOKEN=your-botfather-token
TELEGRAM_ADMIN_CHAT_ID=your-telegram-chat-id
```

### 3. Initialize Supabase Database

1. Open your Supabase project's **SQL Editor**.
2. Execute `supabase-schema.sql` to create all required tables (`notes`, `pyqs`, `documents`, `subjects`, `lectures`, `coordinators`, `admin_credentials`, `coordinator_issues`, `student_issues`, `coordinator_login_logs`).
3. Once `SUPABASE_SERVICE_ROLE_KEY` is configured on the server, run Section 7 of `supabase-schema.sql` to lock down sensitive staff/credential tables via strict Row Level Security (RLS).

### 4. Configure Google Apps Script Storage Vault

1. Log in to `/admin` &rarr; **Statistics**.
2. Copy the built-in **Google Apps Script Code** template and deploy it on [script.google.com](https://script.google.com) as a **Web App** (`Execute as: Me`, `Who has access: Anyone`).
3. Add the generated `/exec` URL under **Add New Drive Vault** (or set `GOOGLE_DRIVE_WEBHOOK_URL` in `.env.local`) and click **Test Connection**.

### 5. Run Development Server

```bash
npm run dev
```

Open [http://localhost:3000](http://localhost:3000) in your browser.

---

## Vercel Deployment

1. Push your fork/repository to GitHub.
2. In **Vercel**, click **Add New &rarr; Project** and import your `NoteBase` repository.
3. Add all variables from `.env.local` under **Project Settings &rarr; Environment Variables** (ensure `SUPABASE_SERVICE_ROLE_KEY` and `ADMIN_SESSION_SECRET` are set on Vercel).
4. Click **Deploy**, then open `/admin` &rarr; **Statistics** to verify **Supabase Cloud** and **Google Drive** connectivity.

---

<div align="center">

Built by **Pushpendra Gora**

</div>
