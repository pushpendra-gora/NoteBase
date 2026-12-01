# NoteBase — Complete Project Documentation, Architecture & User Guide

> **NoteBase** is a full-stack academic resource management platform built for engineering students, academic coordinators, and administrators. It combines a **Next.js (App Router) web application**, a **Supabase PostgreSQL metadata backend**, a **zero-bandwidth direct Google Drive storage vault architecture**, **Progressive Web App (PWA) shell caching**, and a **native Android WebView + Native PDF Renderer app** (with separate `student` and `coordinator` build flavors).

---

## Table of Contents

1. [System Architecture & Tech Stack](#1-system-architecture--tech-stack)
2. [Academic Hierarchy & Supported Categories](#2-academic-hierarchy--supported-categories)
3. [Student Portal (`/`, `/results`) — Features, Internals & How to Use](#3-student-portal---features-internals--how-to-use)
4. [Coordinator Portal (`/coordinator`, `/coordinator/dashboard`) — Features, Internals & How to Use](#4-coordinator-portal-coordinator-coordinatordashboard--features-internals--how-to-use)
5. [Admin Portal (`/admin`) — Features, Internals & How to Use](#5-admin-portal-admin--features-internals--how-to-use)
6. [Zero-Bandwidth Direct Google Drive Upload & Multi-Drive Vault System](#6-zero-bandwidth-direct-google-drive-upload--multi-drive-vault-system)
7. [Android Native Application (`android-app/`) — Student & Coordinator Flavors](#7-android-native-application-android-app--student--coordinator-flavors)
8. [Offline Caching & PWA Architecture](#8-offline-caching--pwa-architecture)
9. [Security, Authentication & Rate-Limiting Architecture](#9-security-authentication--rate-limiting-architecture)
10. [Database Schema & Complete API Reference](#10-database-schema--complete-api-reference)
11. [Environment Setup, Google Apps Script & Deployment Guide](#11-environment-setup-google-apps-script--deployment-guide)

---

## 1. System Architecture & Tech Stack

NoteBase separates **metadata & authentication** from **heavy binary file storage**:

- **Frontend Framework:** Next.js `15.1.0` (`^15.1.0`, React `19.0.0`), TypeScript `^5.7.2`, Tailwind CSS `^3.4.17`, Lucide Icons (`lucide-react`).
- **Database & Metadata Store:** Supabase PostgreSQL (`@supabase/supabase-js`) storing subjects, material links, lecture URLs, coordinator accounts, login audit logs, issue tickets, and admin/drive settings.
- **File Storage (Zero Server Bandwidth):** Google Drive (via Google Apps Script Web Apps that initialize OAuth2 resumable upload sessions). Files up to **500 MB** upload directly in **8 MB chunks** from the user's browser to Google Drive (`https://www.googleapis.com/upload/drive/v3/files`), bypassing Vercel/Next.js serverless payload limits completely.
- **Server-Side Security & Session Layer:** Next.js Route Handlers + Edge Middleware (`src/middleware.ts`) using `scrypt` password hashing, HMAC-SHA256 signed `HttpOnly` cookies, DB-backed revocable session IDs (`jti`), and per-IP/identity login rate limiting.
- **Android Native Layer:** Java-based Android app (`minSdk 24`, `targetSdk 35`) wrapping the deployed web app inside a custom `WebView` with native hardware `PdfRenderer`, a **350 MB LRU disk PDF cache**, native asset streaming (`10 MB` cap for non-PDF cached assets), YouTube deep-linking, and native file chooser/download support.

### High-Level Data Flow

```text
+-------------------+       HTTPS / Metadata        +------------------------+
|  Student / Staff  | <---------------------------> |  Next.js App & APIs    |
|  Browser / App    |                               |  (Vercel / Node + Edge)|
+-------------------+                               +------------------------+
         |                                                      |
         | Direct 8 MB Chunked PUT (Up to 500 MB)               | Service-Role / Anon
         | & Direct Preview/Download                            v
         v                                           +------------------------+
+-------------------+   Init Resumable / Delete      |  Supabase PostgreSQL   |
|   Google Drive    | <----------------------------- |  (Metadata, Auth,      |
|  Storage Vaults   |   via Google Apps Script       |   Counts, Logs, Issues)|
+-------------------+                                +------------------------+
```

---

## 2. Academic Hierarchy & Supported Categories

Defined in `src/data/notesData.ts`:

- **Academic Years (`YEARS`):**
  - `1st Year` &rarr; Semesters: `Semester 1`, `Semester 2`
  - `2nd Year` &rarr; Semesters: `Semester 3`, `Semester 4`
  - `3rd Year` &rarr; Semesters: `Semester 5`, `Semester 6`
  - `4th Year` &rarr; Semesters: `Semester 7`, `Semester 8`
- **1st Year Groups (`FIRST_YEAR_GROUPS`):**
  - `ABCD Group`
  - `EFGH Group`
- **2nd–4th Year Branches (`STANDARD_BRANCHES`):**
  - `CSE(AI&ML)`
  - `Petroleum Engineering`
  - `Chemical Engineering`
  - `Civil Engineering`
  - `Mechanical Engineering`
  - `Electrical Engineering`
  - `Electronics & Communication Engineering`
- **Resource Types:**
  - `Notes` (stored in `notes` table; PDF, Images `.png/.jpg/.jpeg/.webp/.gif`, or HTML `.html/.htm`)
  - `PYQ` (Previous Year Questions, stored in `pyqs` table; PDF, Images, or HTML)
  - `Lectures` (Video lectures / YouTube links / playlists stored in `lectures` table)

---

## 3. Student Portal (`/`, `/results`) — Features, Internals & How to Use

The Student Portal requires **no login** for fast open access.

### 3.1 Features & How Each Feature Works

1. **Cascading 4-Step Material Finder (`src/app/page.tsx`)**
   - **How it works:** Four dependent dropdowns filter down to exact academic resources:
     1. `Year` (`1st Year` – `4th Year`)
     2. `Branch / Group` (`ABCD Group` / `EFGH Group` when `1st Year` is selected; the 7 `STANDARD_BRANCHES` for 2nd–4th Year)
     3. `Semester` (automatically constrained to that year's two semesters via `YEAR_SEMESTER_MAP`)
     4. `Type` (`Notes`, `PYQ`, or `Lectures`)
   - Changing `Year` automatically validates or updates `Branch/Group` and `Semester`.
   - **Filter Memory (`localStorage`):** Selections persist across reloads using `notebase_filter_year`, `notebase_filter_branch`, `notebase_filter_semester`, and `notebase_filter_type` (applied strictly post-hydration to avoid SSR mismatches).
   - **Reset Button:** Clears all 4 dropdowns back to default states and removes the `notebase_filter_*` keys from `localStorage`.
   - **Search Action:** Navigates to `/results?year=...&branch=...&semester=...&type=...` (normalized cleanly for URL parameters).

2. **Lazy Subject-Wise Results Explorer (`src/app/results/page.tsx`)**
   - **How it works:**
     - Fetches subjects for the selected `(year, branch, semester)` via `GET /api/subjects`.
     - Displays a horizontal scrollable subject strip at the top so switching subjects does not reload the page.
     - Uses **lazy per-subject loading**: documents (`/api/documents`) or lectures (`/api/lectures`) are only fetched when a subject is selected (with in-memory caching on the page to minimize API/DB load).
     - Also includes a local live search box inside the selected subject to filter materials by filename/title.

3. **Universal Inline Preview Modal (`src/components/PdfPreviewModal.tsx`)**
   - Automatically detects file category (`pdf`, `image`, `html`, or `lecture`) via `detectPreviewFileCategory()` using filename, URL, and storage path:
     - **PDFs:**
       - On Web: Embeds Google Drive's `/preview` iframe (`https://drive.google.com/file/d/<ID>/preview`) or a local `Blob` object URL when offline.
       - On Android App: Automatically launches the native `PdfRenderer` view (`window.NoteBaseAndroid.openNativePdfViewer`), falling back gracefully if unavailable.
     - **Images (`.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`):**
       - Resolves direct image streams across Google Drive URL fallbacks (`/thumbnail`, `lh3.googleusercontent.com/d/<ID>`, `uc?export=view&id=<ID>`).
       - Supports pinch-to-zoom, double-tap zoom (`100%` to `300%`), zoom +/- toolbar controls, and reset.
     - **HTML Notes (`.html`, `.htm`):**
       - On Web: Fetches safe HTML or renders via `/api/preview-file` inside a restricted `<iframe sandbox="allow-scripts">` (never granting `allow-same-origin` on untrusted HTML).
     - **Lectures / Videos:**
       - Extracts YouTube video IDs / playlist IDs and embeds privacy-enhanced `https://www.youtube-nocookie.com/embed/...`.
       - On Android, offers/launches directly into the native YouTube app (`openExternalUrl`).

4. **Direct File Download & Android Native Download Bridge**
   - Clicking **Download** converts Drive links into direct download endpoints (`https://drive.google.com/uc?export=download&id=<ID>`) or Blob downloads on Web.
   - Inside the Android WebView app, calls `window.NoteBaseAndroid.downloadFile(...)` to trigger Android's native `DownloadManager` / file save flow with notification progress.

5. **3-Dot Portal Menu (`src/components/PortalAboutMenu.tsx`) — Student Issue Reporting & About**
   - Top-right 3-dot icon exposes:
     - **Report Issue:** Opens a modal where students submit feedback, broken-link reports, or missing-note requests (`POST /api/student-issues`). Protected against spam by a **5 submissions per 10-minute IP rate limit**. Optional metadata tags (`year`, `branch`, `semester`, `subject`, `noteTitle`) are attached automatically when submitted from `/results`.
     - **About NoteBase:** Shows app details and attribution (`Made by Pushpendra Gora`).

### 3.2 How to Use (Student Guide)

1. Open `/` in your browser (or launch the NoteBase Student Android app).
2. Select **Year** &rarr; **Branch / Group** &rarr; **Semester** &rarr; **Type** (`Notes`, `PYQ`, or `Lectures`).
3. Click **Search** to open `/results`.
4. Tap any **Subject pill** at the top to load its materials.
5. Use the subject search box if needed to filter files by name.
6. Tap a file card or **Preview** to read PDFs/images/HTML inline (or watch embedded YouTube lectures). Tap **Download** to save the file locally.
7. To report a broken file or request missing notes, tap the top-right **3-dot menu &rarr; Issue**, fill in the message, and submit.

---

## 4. Coordinator Portal (`/coordinator`, `/coordinator/dashboard`) — Features, Internals & How to Use

Branch/Year Coordinators upload and curate materials scoped strictly to their assigned **Year + Branch** (e.g., `2nd Year` — `CSE(AI&ML)`).

### 4.1 Features & How Each Feature Works

1. **Scoped Coordinator Login (`src/app/coordinator/page.tsx`, `/api/coordinator/auth`)**
   - Coordinators log in using **Year** + **Branch/Group** + **Password** (no email/username needed).
   - Server validates against the `coordinators` table (`status !== 'Inactive'`), verifies `scrypt` password hashes (auto-upgrading legacy plaintext passwords in DB on login), records an entry in `coordinator_login_logs`, writes a fresh single-session `active_session_id` (`jti`) with a 1-hour expiry (`session_expires_at`), and issues an `HttpOnly` HMAC-SHA256 cookie (`notebase_coordinator_session`).
   - Protected by Edge Middleware (`src/middleware.ts`), which verifies both the cookie signature and live DB `active_session_id` + `session_expires_at` on every `/coordinator/dashboard` navigation.
   - **Rate Limiting:** 3 wrong password attempts on a `(IP + Year + Branch)` key trigger a **15-minute lockout** (`429`).

2. **1-Hour Inactivity Auto-Logout & Session Keep-Alive (`PUT /api/coordinator/auth`)**
   - While active inside `/coordinator/dashboard`, user interactions (clicks, key presses, pointer activity) trigger periodic `PUT /api/coordinator/auth` heartbeats (throttled to at most once every 5 minutes) to slide the 1-hour DB expiry and cookie forward.
   - If idle for 1 hour (or if signed out / password changed / account deactivated or superseded by another login), the session invalidates immediately and redirects to `/coordinator`.

3. **Coordinator Dashboard Overview & KPI Cards**
   - Displays scope-specific counts for the coordinator's branch & year (`Notes`, `PYQs`, `Lectures`, `Total Subjects`).
   - Top-right **Profile Menu** shows coordinator identity, configured Google Drive storage availability (`isGoogleDriveConfigured()`), **Change Password** modal (`PATCH /api/coordinator/auth`), and **Sign Out** (`DELETE /api/coordinator/auth`).

4. **Unified Upload Material & Lecture Tool (`Upload` view)**
   - **For `Notes` and `PYQ`:**
     - Validates file extension/MIME type (`src/lib/fileValidation.ts`: PDF, PNG/JPG/JPEG/WEBP/GIF images, HTML/HTM) and file size (&le; **500 MB**).
     - Displays real-time progress bar (`UploadProgressBar.tsx`) with percentage, uploaded/total MB, and upload speed (`MB/s`).
     - Uploads directly to the active Google Drive vault in **8 MB resumable chunks**, then inserts the metadata row into Supabase (`POST /api/documents`).
     - **Automatic Rollback Safety:** If the Supabase database save fails after the Drive upload succeeds, the client immediately triggers a Drive file cleanup call (`DELETE /api/upload-drive`) so no orphaned files remain in Google Drive.
   - **For `Lectures`:**
     - Validates `https://` or `http://` video URLs (YouTube videos, playlists, or external lecture links via `src/lib/urlSafety.ts`), saves metadata directly to the `lectures` table (`POST /api/lectures`), and creates no Drive file.

5. **Manage Notes, PYQs & Lectures (`Notes`, `PYQs`, `Lectures` views)**
   - Filter by Semester / Subject / search text.
   - Actions per item: **Preview**, **Download** (for Notes/PYQs), **Rename / Edit Title** (`PATCH /api/documents` or `PATCH /api/lectures`), and **Delete** (`DELETE /api/documents` also deletes the backing Google Drive file via `serverDrive.ts` using its Drive File ID).

6. **Manage Subjects (`Add Subject` view)**
   - View subjects per semester for the coordinator's branch/year.
   - **Add**, **Rename**, or **Delete** subjects (`POST`/`PATCH`/`DELETE` `/api/subjects`). Deleting a subject checks or cleans up its linked scope cleanly.

7. **Coordinator Issues (`Issues` view)**
   - Coordinators can submit technical/platform/storage issue reports directly to the Super Admin (`POST /api/issues`) and track their ticket status (`open` vs `solved`) along with Admin resolution notes.

### 4.2 How to Use (Coordinator Guide)

1. Go to `/coordinator` (or launch the Coordinator Android app flavor).
2. Select your assigned **Year** and **Branch / Group**, enter your **Password**, and tap **Sign In**.
3. **To Upload Notes or PYQs:**
   - Open **Upload** from the left sidebar.
   - Choose **Semester**, **Subject**, **Resource Type** (`Notes` or `PYQ`), and pick a file (PDF, image, or HTML up to 500 MB) — optionally customize the display title.
   - Click **Upload Material** and wait for the chunked progress bar to finish.
4. **To Add a Video Lecture:**
   - In **Upload**, switch type to **Lectures**, choose **Semester** & **Subject**, enter the lecture **Title** and **YouTube / Video URL**, and submit.
5. **To Add/Edit Subjects:**
   - Open **Add Subject**, pick a semester, enter the subject name, and click **Add Subject** (or click Edit/Delete beside an existing subject).
6. **To Rename or Remove Files:**
   - Go to **Notes**, **PYQs**, or **Lectures**, use the subject/search filters, and click **Preview**, **Edit**, **Download**, or **Delete**.
7. **To Report an Issue or Change Password:**
   - Use **Issues** in the sidebar to message the Admin, or click your **Profile Avatar** &rarr; **Change Password**.

---

## 5. Admin Portal (`/admin`) — Features, Internals & How to Use

The Super Admin Portal provides global control over the entire NoteBase platform across all years, branches, coordinators, subjects, materials, issues, and Google Drive storage vaults.

### 5.1 Sidebar Views & Features (`src/app/admin/page.tsx`)

1. **Admin Authentication & Session Management (`/api/admin/auth`)**
   - Login uses **Admin ID** + **Admin Password** (`POST /api/admin/auth`), verified against `admin_credentials` in Supabase (with fallback/bootstrap from `ADMIN_DEFAULT_ID` and `ADMIN_DEFAULT_PASSWORD` env vars, auto-upgrading legacy plaintext passwords to `scrypt$`).
   - Issues an HMAC-SHA256 `HttpOnly` cookie (`notebase_admin_session`) valid for **7 days**.
   - **Rate Limiting:** 3 failed attempts per IP trigger a **15-minute lockout** (`429`).
   - Profile menu allows **Change Password** (`PATCH /api/admin/auth`) and **Sign Out** (`DELETE /api/admin/auth`).

2. **Dashboard View (`Dashboard`)**
   - Top KPI cards (clickable shortcuts to `All Materials` / `Coordinators`): **Total Notes**, **PYQs**, **Coordinators**, **Total Files**.
   - **Academic Overview Grid:** Live per-year file counters for `1st Year` (Groups), `2nd Year` (Sem 3–4), `3rd Year` (Sem 5–6), and `4th Year` (Sem 7–8). Clicking any year card jumps straight into `Manage by Year`.
   - Uses fast `material_counts` JSONB counter summary via `GET /api/admin/summary` (backed by `src/lib/serverCounters.ts`), showing a one-click Copy SQL banner if the `material_counts` column hasn't been added yet.
   - Displays **Supabase Cloud Database** live sync status & error diagnostics if misconfigured.

3. **Coordinators Management (`Coordinators`)**
   - Create, edit, activate/deactivate (`Active` / `Inactive`), reset passwords, and delete coordinators (`GET`/`POST`/`PATCH`/`DELETE` `/api/coordinators`).
   - Search and filter coordinators by Year, Branch, Status, or Name.

4. **Coordinator Login Logs (`Coordinator Login Logs`)**
   - Displays the **latest 10 login audit events** from `coordinator_login_logs` along with total log count in DB.
   - Includes a **From Date / To Date** range picker and **Delete Logs in Range** (`DELETE /api/coordinator-logs`) to prune older audit logs safely.
   - If the `coordinator_login_logs` table is missing, provides a one-click **Copy Login Logs Table SQL** helper.

5. **Coordinator Issues (`Issues`) & Students Issues (`Student Issues`)**
   - Both views reuse `src/components/AdminIssuesPanel.tsx` backed by `/api/issues` and `/api/student-issues`, with live open-issue badge counters in the sidebar.
   - Supports filtering (`All`, `Open`, `Solved`), writing custom **Admin Resolution Notes**, toggling **Mark Solved / Reopen**, deleting individual tickets, **Delete Solved**, or **Delete All**.

6. **All Materials Explorer (`All Materials`)**
   - Cross-platform explorer across `Notes`, `PYQs`, and `Lectures` with **Year**, **Branch**, **Semester**, **Type**, and keyword filters.
   - Performance guardrails: loads efficiently with **Show 5 Recent** / **Load 5 More** incremental pagination.
   - Supports **Single-Item Actions** (Preview, Download, Rename/Edit via `Edit Material` modal, Delete) and **Multi-Select Bulk Actions** (select checkboxes &rarr; **Bulk Download** or **Bulk Delete**, cleaning up both Supabase rows and Google Drive files).

7. **Upload Material (`Upload Material`) & Add Subject (`Add Subject`)**
   - Full Admin version of Upload & Subject creation: works across **any Year, Branch/Group, and Semester** (not locked to one branch like coordinators).

8. **Manage by Year (`Manage by Year`) & Manage by Branch (`Manage by Branch`)**
   - **Manage by Year:** Select any academic year (`1st Year`–`4th Year`), filter by Type (`All`, `Notes`, `PYQs`, `Lectures`), and inspect/manage all materials for that year.
   - **Manage by Branch:** Select any Group (`ABCD Group`, `EFGH Group`) or Branch (`CSE(AI&ML)`, etc.) to browse and manage all materials across semesters for that department.

9. **Statistics & Cloud Storage Vaults (`Statistics`)**
   - Top 4 KPI cards: **Total Documents**, **Video Lectures**, **Supabase Cloud Health**, and **Active Google Drive**.
   - **Multi-Drive Vault Registry (`/api/admin/config`):**
     - Supports registering multiple Google Drive accounts/folders (via Apps Script Web App URLs stored strictly server-side in `admin_credentials.gdrive_drives` or numbered `GOOGLE_DRIVE_<N>_*` env vars — webhook URLs are masked and never leaked in browser state/DevTools).
     - Switch the **Active Upload Drive** at any time with one click when a Google account reaches its storage quota, **Test Connection** (`PUT /api/admin/config`), or copy the built-in **60-Second Google Apps Script Code** template directly to clipboard.
     - Automatically syncs and verifies Supabase table connectivity.

10. **Quick Portal Links (`Portal Links`)**
    - Collapsible sidebar section giving Admins one-click external links to open the Student Portal (`/`) and Coordinator Portal (`/coordinator`).

### 5.2 How to Use (Admin Guide)

1. Navigate to `/admin` and sign in with your Admin ID and password.
2. **Initial Cloud Setup (first time only):**
   - Go to **Statistics** &rarr; expand or copy the **Google Apps Script Code** &rarr; deploy it as a Google Apps Script Web App (`Execute as: Me`, `Who has access: Anyone`) &rarr; click **Add New Drive Vault**, paste the Web App URL (and optional Google Drive Folder ID), check **Set as Active Upload Drive**, and save.
   - Click **Test Connection** to confirm both Supabase and Google Drive report Online.
3. **Onboarding Coordinators:**
   - Go to **Coordinators** &rarr; **Add Coordinator** &rarr; fill in Name, Year, Branch/Group, Initials, Status (`Active`), and a strong password. Share the password with the branch coordinator.
4. **Daily Operations:**
   - Check sidebar badges on **Coordinator Issues** and **Students Issues** to resolve tickets.
   - Review **Coordinator Login Logs** to audit dashboard access or prune old date ranges.
   - Use **All Materials**, **Manage by Year**, or **Manage by Branch** to audit, rename, preview, bulk-download, or delete uploads.

---

## 6. Zero-Bandwidth Direct Google Drive Upload & Multi-Drive Vault System

Standard Next.js API routes on Vercel have strict request body size limits (~4.5 MB). NoteBase solves this in `src/lib/googleDriveService.ts` + `src/app/api/upload-drive/route.ts` + `src/lib/serverDrive.ts`:

### How the Upload Pipeline Works Step-by-Step

1. **Client Pre-Validation:** `validateUploadFile()` checks file size (`<= 500 MB`), extension (`.pdf`, `.png`, `.jpg`, `.jpeg`, `.webp`, `.gif`, `.html`, `.htm`), and MIME type (`application/pdf`, `image/*`, `text/html`, plus fallback handling when mobile pickers omit MIME types).
2. **Server Session Initialization (`POST /api/upload-drive`):**
   - Requires an authenticated **Admin or Coordinator** session.
   - Server reads the active Google Drive vault (`resolveActiveDriveConfig()` from DB `gdrive_drives` or env vars).
   - Server posts `{ action: 'initResumable', fileName, mimeType, fileSize, folderId }` to the private Google Apps Script Web App URL (keeping the webhook URL completely hidden from the client).
   - Apps Script uses `ScriptApp.getOAuthToken()` to open a Google Drive v3 resumable upload session (`https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable`) and returns the temporary one-time `uploadUrl` + target `folderId`.
3. **Direct Chunked Browser &rarr; Google Drive Transfer:**
   - The browser splits the file into **8 MB slices** (`RESUMABLE_CHUNK_BYTES = 8 * 1024 * 1024`) and uploads each slice via `XMLHttpRequest PUT` with `Content-Range` directly to Google's upload URL.
   - Live progress (`uploadedBytes`, `totalBytes`, `percentage`) feeds `UploadProgressBar.tsx` with real-time `MB/s` speed calculation.
   - Handles `308 Resume Incomplete` (byte-range confirmation) and final `200`/`201` completion responses containing Google Drive `fileId`.
4. **Finalize Public Sharing (`POST /api/upload-drive` with `action: 'finalizeUpload'`):**
   - Server calls Apps Script to set `DriveApp.Access.ANYONE_WITH_LINK` + `VIEW` permission on the newly created `fileId` and returns `fileUrl` (`/view?usp=sharing`) and `downloadUrl` (`uc?export=download&id=...`).
5. **Metadata Commit + Atomic Rollback:**
   - Client saves the document metadata + `drive:<fileId>` reference to `/api/documents`.
   - If `/api/documents` returns an error (or is unreachable), the client calls `DELETE /api/upload-drive` so the partial/orphaned Google Drive file is trashed automatically.

### Multi-Drive Vault Resolution (`src/lib/serverDrive.ts`)

- Supports two configuration sources merged seamlessly on the server:
  1. **Database Registry:** `admin_credentials.gdrive_drives` (JSON array of vaults) and `active_drive_id`.
  2. **Environment Variables:** Primary `GOOGLE_DRIVE_WEBHOOK_URL` / `GOOGLE_DRIVE_FOLDER_ID` plus numbered slots `GOOGLE_DRIVE_1_WEBHOOK_URL` ... `GOOGLE_DRIVE_<N>_WEBHOOK_URL` (with optional `_FOLDER_ID` and `_NAME`).
- When deleting an older file stored on a previous Drive vault (`driveFileId`), `serverDrive.ts` can resolve the right drive context so deletions continue to work even after the Admin switches the active upload drive to a newer vault.

---

## 7. Android Native Application (`android-app/`) — Student & Coordinator Flavors

Located in `android-app/`, built with Gradle Android flavors so two distinct APKs/apps share one codebase (`app/build.gradle`):

- **`student` flavor (`com.notebase.student`):** Opens `/` (`https://notebase-sigma.vercel.app/`), providing students read/download/offline access and Native PDF viewing.
- **`coordinator` flavor (`com.notebase.coordinator`):** Opens `/coordinator` directly for coordinator sign-in and file uploads from mobile storage.

### Key Android Features & Internals

1. **JavaScript Bridge (`NoteBaseAndroid` in `MainActivity.java`)**
   - Connects the WebView UI (`src/app/results/page.tsx`, `PdfPreviewModal.tsx`, `offlineCache.ts`) to native Android capabilities:
     - `openNativePdfViewer(url, title, docId, forceRefresh)` &rarr; launches native full-screen `NativePdfViewerView` overlay.
     - `isPdfCached(docId, url)` / `removeCachedPdf(docId, url)` / `syncOfflinePdfCache(activeDocIdsJson)` &rarr; checks, deletes, and prunes disk-cached PDFs when documents are deleted from the server.
     - `downloadFile(url, fileName, mimeType)` &rarr; handles native Android file downloads (including `blob:` URLs via WebView download bridge and Google Drive direct downloads).
     - `fetchDirectDriveBase64(url)` &rarr; natively downloads non-PDF offline assets (images/HTML up to **10 MB** cap) cleanly around WebView CORS limits so they can be saved in IndexedDB.
     - `openExternalUrl(url)` &rarr; launches external intents such as the native YouTube app (`vnd.youtube:` / `Intent.ACTION_VIEW`) or browser.

2. **Native Hardware PDF Viewer (`NativePdfViewerView.java`) & Disk Cache (`PdfCacheManager.java`)**
   - Uses Android's built-in `android.graphics.pdf.PdfRenderer` with smooth pinch-to-zoom (`1.0f` to `4.0f` scale, double-tap `2.25f` toggle), page-by-page lazy bitmap rendering, and hardware acceleration.
   - `PdfCacheManager` maintains a disk cache inside `cacheDir/notebase_pdf_cache` capped at **350 MB (`MAX_CACHE_BYTES = 350L * 1024L * 1024L`)** using **Least-Recently-Used (LRU)** eviction (touching accessed files so frequently opened notes stay cached).
   - Follows up to `MAX_REDIRECTS = 6` HTTP redirects safely, handles Google Drive confirmation HTML pages, verifies PDF byte headers, and writes atomically via a `.tmp` file (`sync()` + rename) so interrupted transfers never corrupt the cache.

3. **Mobile Upload File Chooser & Back Navigation**
   - `MainActivity.java` overrides `onShowFileChooser` with Android runtime storage/URI permissions (`takePersistableUriPermission` fallback & multi-MIME support) so Coordinators can upload PDFs, images, and HTML files seamlessly from Android's file picker.
   - System Back button intelligently closes the native PDF viewer first, navigates back inside WebView history if available, or closes modal overlays cleanly.

---

## 8. Offline Caching & PWA Architecture

NoteBase supports two complementary offline layers (`public/sw.js` and `src/lib/offlineCache.ts`):

1. **Service Worker App-Shell Caching (`public/sw.js` + `src/components/ServiceWorkerRegistrar.tsx`)**
   - Registered automatically on page load with cache bucket `notebase-shell-v5`.
   - Caches the app shell (`/`, `/results`, `/logo.png?v=2`, Next.js `/_next/static/*` bundles) using network-first / stale-while-revalidate strategies.
   - Explicitly bypasses `/api/*`, non-GET requests, cross-origin requests, `/admin`, and `/coordinator` routes so authenticated portals and live API mutations never serve stale data.

2. **IndexedDB + Native PDF Offline Cache (`src/lib/offlineCache.ts`)**
   - Inside `/results`, students (especially in Android WebView) can save or view offline copies of materials:
     - **Subject & Material Snapshots:** Stores subject lists and document arrays in IndexedDB (`notebase_offline_db`) so browsing `/results` offline restores previously fetched lists cleanly.
     - **PDFs (Android):** Stored on disk by `PdfCacheManager` (up to 350 MB LRU).
     - **Images & HTML (IndexedDB):** Downloaded via `fetchDirectDriveBase64` (native Android bridge) or Web fetch and stored as Blobs in IndexedDB for offline inline rendering inside `PdfPreviewModal.tsx`.
     - **Server Deletion Reconciliation (`reconcileServerDocsWithLocal`):** Whenever the device is online and `/api/documents` returns authoritative server data, NoteBase automatically purges any locally cached file (both IndexedDB blobs and Android native PDF cache files) whose document ID no longer exists on the server, ensuring deleted or replaced materials never linger offline.

---

## 9. Security, Authentication & Rate-Limiting Architecture

Security controls are enforced server-side in `src/lib/serverAuth.ts`, `src/middleware.ts`, `next.config.mjs`, `src/lib/urlSafety.ts`, and `src/lib/fileValidation.ts`:

1. **Password Hashing (`scrypt`):**
   - Passwords are hashed using Node's `crypto.scryptSync` with 16-byte random salts (`scrypt$<salt>$<hash>`) and verified via timing-safe comparison (`crypto.timingSafeEqual`).
   - Legacy plaintext rows in `admin_credentials` or `coordinators` are automatically upgraded in place to `scrypt$` hashes on their next successful login or Admin save.

2. **Signed `HttpOnly` Session Cookies & DB Session Revocation:**
   - **Admin Cookie (`notebase_admin_session`):** HMAC-SHA256 signed payload (`ADMIN_SESSION_SECRET` / `SESSION_SECRET`), `HttpOnly`, `SameSite=Lax`, `Path=/`, `Secure` in production, 7-day expiry.
   - **Coordinator Cookie (`notebase_coordinator_session`):** HMAC-SHA256 signed payload carrying coordinator ID, Year, Branch, and a random 16-byte `jti` token ID, 1-hour sliding expiry.
   - **Edge Middleware (`src/middleware.ts`):** Every request to `/coordinator/dashboard` passes through Edge verification (`crypto.subtle` HMAC check) plus a live Supabase lookup verifying `status !== 'Inactive'`, `active_session_id === payload.jti`, and `session_expires_at > now`. Any legacy query parameters are stripped cleanly, and `Cache-Control: no-store` prevents back-button cache leaks after logout.

3. **Brute-Force Rate Limiting (`src/lib/serverAuth.ts`):**
   - **Admin Login & Coordinator Login (`Year + Branch` scoped):** Maximum **3 failed attempts** per IP (or `IP + Year + Branch` for coordinators) before a **15-minute lockout (`429 Too Many Requests`)**.
   - **Student Issue Reports (`/api/student-issues`):** Maximum **5 reports per 10-minute window** per IP.

4. **Strict Origin / CSRF & URL Safety Validation:**
   - All mutating API routes verify same-origin requests (`isSameOriginRequest()` checking `Origin` / `Referer` against `Host` / `x-forwarded-host`, allowing trusted same-site fetches cleanly while blocking cross-site forged POST/PATCH/DELETE calls).
   - `src/lib/urlSafety.ts` blocks `javascript:`, `data:`, `vbscript:`, private IP/loopback SSRF targets on `/api/preview-file`, and validates allowed Google Drive / YouTube / standard `http(s)` links.
   - `next.config.mjs` attaches security headers globally: `X-Frame-Options: SAMEORIGIN`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Permissions-Policy`, and `Strict-Transport-Security`.

5. **Database-Level RLS Hardening (`supabase-schema.sql`):**
   - API routes use `SUPABASE_SERVICE_ROLE_KEY` server-side (`src/lib/supabaseService.ts`) when configured, allowing Section 7 of `supabase-schema.sql` to lock down `coordinators`, `admin_credentials`, `coordinator_issues`, `student_issues`, and `coordinator_login_logs` exclusively to `service_role` while leaving curriculum tables safely read-only to public `anon`.

---

## 10. Database Schema & Complete API Reference

### 10.1 Supabase Tables (`supabase-schema.sql`)

| Table Name | Purpose | Key Columns |
| :--- | :--- | :--- |
| `notes` | Uploaded Note documents (PDF/Image/HTML) | `id`, `title`, `branch`, `year`, `semester`, `subject`, `file_url`, `file_path`, `size`, `uploaded_by`, `created_at` |
| `pyqs` | Uploaded PYQ documents | Same schema as `notes` |
| `documents` | Legacy compatibility table | Same core document columns (kept for backward compatibility) |
| `subjects` | Curriculum subjects by Year, Branch, Semester | `id`, `name`, `branch`, `year`, `semester`, `created_at` |
| `lectures` | Video / YouTube lecture links | `id`, `title`, `branch`, `year`, `semester`, `subject`, `video_url`, `uploaded_by`, `created_at` |
| `coordinators` | Coordinator accounts & active session locks | `id`, `name`, `branch`, `year`, `initials`, `password`, `status`, `active_session_id`, `session_expires_at`, `created_at` |
| `admin_credentials` | Admin login, multi-drive vault registry & counter cache | `id`, `admin_id`, `password`, `gdrive_webhook`, `gdrive_folder_id`, `active_drive_id`, `gdrive_drives`, `material_counts`, `updated_at` |
| `coordinator_issues` | Issues raised by Coordinators for Admin | `id`, `coordinator_id`, `coordinator_name`, `year`, `branch`, `title`, `description`, `status`, `admin_note`, `created_at`, `updated_at` |
| `student_issues` | Issues/requests raised by Students | `id`, `student_name`, `year`, `branch`, `semester`, `subject`, `note_title`, `title`, `description`, `status`, `admin_note`, `created_at`, `updated_at` |
| `coordinator_login_logs` | Audit trail of Coordinator logins | `id`, `coordinator_id`, `coordinator_name`, `year`, `branch`, `ip_address`, `user_agent`, `logged_in_at` |

---

### 10.2 Next.js API Route Inventory (`src/app/api/*`)

| Endpoint | Methods | Auth Required | Purpose |
| :--- | :--- | :--- | :--- |
| `/api/status` | `GET` | Public | Returns Supabase & Google Drive connectivity health flags (`connected`, `driveConfigured`) without exposing secrets. |
| `/api/subjects` | `GET`, `POST`, `PATCH`, `DELETE` | `GET`: Public; Write ops: Admin or matching Coordinator | Fetches subjects by `(year, branch, semester)` or creates/renames/deletes subjects (and handles `material_counts` updates). |
| `/api/documents` | `GET`, `POST`, `PATCH`, `DELETE` | `GET`: Public; Write ops: Admin or matching Coordinator | Queries `notes`/`pyqs` (supports scoped single/bulk fetches), creates/renames documents, and deletes both DB rows and linked Google Drive files. |
| `/api/lectures` | `GET`, `POST`, `PATCH`, `DELETE` | `GET`: Public; Write ops: Admin or matching Coordinator | Lists, adds, renames, or deletes `lectures` video link records with URL safety validation. |
| `/api/upload-drive` | `POST`, `DELETE` | Admin or Coordinator | Initializes Google Drive resumable upload sessions (`initResumable`), shares uploaded files (`finalizeUpload`), runs legacy small uploads, or rolls back/deletes Drive files by ID. |
| `/api/preview-file` | `GET` | Public (SSRF-guarded) | Safe proxy/viewer fetch for allowed HTML/file previews with private IP/SSRF & domain checks (`urlSafety.ts`). |
| `/api/student-issues` | `GET`, `POST`, `PATCH`, `DELETE` | `POST`: Public (rate-limited 5/10m); `GET`/`PATCH`/`DELETE`: Admin | Submits student issue tickets and lets Admin filter, update status/notes, or purge tickets. |
| `/api/issues` | `GET`, `POST`, `PATCH`, `DELETE` | Admin or Coordinator (scoped) | Lets Coordinators submit & read their own branch/year issues and Admin resolve/delete any coordinator ticket. |
| `/api/coordinator/auth` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | `POST`: Credentials; `GET`/`PUT`/`PATCH`/`DELETE`: Active Coordinator session | Checks session validity (`GET`), logs in + writes audit log (`POST`), refreshes 1-hour idle timer (`PUT`), changes password (`PATCH`), and signs out (`DELETE`). |
| `/api/coordinators` | `GET`, `POST`, `PATCH`, `DELETE` | Admin | Full Coordinator CRUD (create, edit, activate/deactivate, reset password, delete). |
| `/api/coordinator-logs` | `GET`, `DELETE` | Admin | Fetches latest 10 login logs + DB total count, or deletes logs within a `from`–`to` date range. |
| `/api/admin/auth` | `GET`, `POST`, `PATCH`, `DELETE` | `POST`: Admin ID/Pass; others: Admin session | Verifies/checks Admin session, performs login, changes Admin password, and logs out. |
| `/api/admin/config` | `GET`, `POST`, `PUT`, `PATCH`, `DELETE` | Admin | Manages multi-drive Google Drive vault registry (list vaults safely masked, add vault, test connection, switch active drive, remove vault). |
| `/api/admin/summary` | `GET` | Admin | Fast dashboard summary (per-type & per-year file counts from `material_counts`, coordinator count, open issue counts). |

---

## 11. Environment Setup, Google Apps Script & Deployment Guide

### 11.1 Required & Optional Environment Variables (`.env.example`)

```env
# Supabase Configuration (Required)
NEXT_PUBLIC_SUPABASE_URL=https://your-project-id.supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=your-anon-key
SUPABASE_SERVICE_ROLE_KEY=your-service-role-key

# Primary Google Drive Apps Script Vault (Optional if configured via Admin UI)
GOOGLE_DRIVE_WEBHOOK_URL=https://script.google.com/macros/s/YOUR_DEPLOY_ID/exec
GOOGLE_DRIVE_FOLDER_ID=your-google-drive-folder-id

# Optional Multi-Drive Slots (1, 2, 3...)
# GOOGLE_DRIVE_1_NAME=Drive Vault 1
# GOOGLE_DRIVE_1_WEBHOOK_URL=...
# GOOGLE_DRIVE_1_FOLDER_ID=...

# Admin Bootstrap & Cookie Signing Secrets
ADMIN_DEFAULT_ID=admin
ADMIN_DEFAULT_PASSWORD=your-strong-initial-password
ADMIN_SESSION_SECRET=long-random-hex-secret-at-least-32-chars
```

> **Note:** `SUPABASE_SERVICE_ROLE_KEY` and `ADMIN_SESSION_SECRET` / `SESSION_SECRET` must **never** be prefixed with `NEXT_PUBLIC_` and are strictly server-only.

### 11.2 Local Development & Build Commands

```bash
# Install dependencies
npm install

# Run development server
npm run dev

# Type check & lint
npx tsc --noEmit
npm run lint

# Production build & start
npm run build
npm start
```

### 11.3 Database & Drive Provisioning Checklist

1. **Create Supabase Project:**
   - Open Supabase **SQL Editor**, paste the contents of `supabase-schema.sql`, and execute Sections 1–6 (and enable Section 7 strict RLS once `SUPABASE_SERVICE_ROLE_KEY` is configured in production).
2. **Set Up Google Drive Apps Script:**
   - Open [script.google.com](https://script.google.com), create a new project, and paste the **Google Apps Script Code** from Admin &rarr; **Statistics** (or `src/lib/googleDriveService.ts`).
   - Run the initialization once or deploy directly via **Deploy &rarr; New deployment &rarr; Web app** (`Execute as: Me`, `Who has access: Anyone`).
   - Copy the generated `/exec` Web App URL and add it either in **Admin &rarr; Statistics &rarr; Add Drive Vault** or `.env` (`GOOGLE_DRIVE_WEBHOOK_URL`).
3. **Verify Production Readiness:**
   - Open `/admin` &rarr; log in &rarr; visit **Statistics** &rarr; run **Test Connection** to confirm Supabase + Google Drive show **Online & Active**.
   - Test a sample upload & preview from `/coordinator` or `/admin`, then confirm visibility on `/`.
4. **Build Android APKs (Optional):**
   - Open `android-app/` in Android Studio or run Gradle (`./gradlew assembleStudentRelease` / `./gradlew assembleCoordinatorRelease`) after verifying `build.gradle` base URL matches your deployed domain.
