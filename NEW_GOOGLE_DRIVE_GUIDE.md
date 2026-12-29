# NoteBase — New Google Drive Add Karne Ki Complete Guide

Jab aapki purani Google Drive (15 GB ya quota) bhar jaye, tab aap bina kisi data loss ke **kitni bhi nayi Google Drives** (`Drive 2`, `Drive 3`, `Drive 4`, ...) add kar sakte hain.

- **Purani Drives Safe Rahengi:** Students aur Coordinators purani drives me pehle se saved saari PDFs hamesha read, preview, download, aur delete kar payenge.
- **Naye Uploads Sirf Selected Drive Me Jayenge:** Admin jo Drive **"Active Upload Drive"** select karega, sabhi Coordinators aur Admin ke naye uploads sirf usi Drive me jayenge.
- **Coordinator & Student Ko Kuch Pata Nahi Chalega:** Unke liye app bilkul pehle jaisa normal kaam karega.

---

## Step 0: One-Time Supabase SQL Setup (Sirf Pehli Baar)

Supabase Dashboard → **SQL Editor** → **New Query** me ye 2 lines run karein (ya updated `supabase-schema.sql` run karein):

```sql
alter table public.admin_credentials add column if not exists active_drive_id text;
alter table public.admin_credentials add column if not exists gdrive_drives jsonb default '[]'::jsonb;
```

*(Ye command safe hai; pehle se maujood data bilkul delete nahi hoga.)*

---

## Step 1: Naye Google Account Me Apps Script Deploy Karein

1. Apne **naye Google Account** se [Google Drive](https://drive.google.com) open karein.
2. *(Optional)* Ek folder banayein (e.g., `NoteBase Uploads 2`), usko open karein, aur browser URL me `folders/` ke baad likha ID copy kar lein — ye aapka **Folder ID** hoga. (Agar blank chhodenge to script automatically folder bana degi.)
3. Google Drive me **New** → **More** → **Google Apps Script** kholein.
4. Purana saara code delete karke ye code paste karein *(is me Direct 500 MB upload support inbuilt hai)*:

```javascript
function verifyCallerSecret(providedSecret) {
  var expected = PropertiesService.getScriptProperties().getProperty('NOTEBASE_SCRIPT_SECRET');
  if (!expected || String(expected).trim() === '') {
    return false;
  }
  var a = String(providedSecret || '');
  var b = String(expected);
  if (a.length !== b.length) return false;
  var diff = 0;
  for (var i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function resolveTargetFolder(folderId) {
  if (folderId && String(folderId).trim() !== "") {
    var raw = String(folderId).trim();
    var folderMatch = raw.match(/\/folders\/([a-zA-Z0-9_-]+)/) || raw.match(/[?&]id=([a-zA-Z0-9_-]+)/);
    var cleanId = folderMatch && folderMatch[1] ? folderMatch[1] : raw;
    return DriveApp.getFolderById(cleanId);
  }
  var folderName = "NoteBase Uploads";
  var folders = DriveApp.getFoldersByName(folderName);
  return folders.hasNext() ? folders.next() : DriveApp.createFolder(folderName);
}

function doPost(e) {
  try {
    var rawData = e.postData.contents;
    var data = JSON.parse(rawData);

    if (!verifyCallerSecret(data && data.secret)) {
      return ContentService.createTextOutput(JSON.stringify({
        success: false,
        error: "Unauthorized caller"
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 1. Direct 500MB Browser-to-Drive Resumable Upload Session Token
    if (data.action === 'getTokenAndFolder') {
      var targetFolder = resolveTargetFolder(data.folderId);
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        accessToken: ScriptApp.getOAuthToken(),
        folderId: targetFolder.getId()
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 2. Finalize sharing permissions after direct upload
    if (data.action === 'finalizeFile') {
      if (!data.fileId || String(data.fileId).trim() === "") {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          error: "Missing fileId for finalizeFile"
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var fId = String(data.fileId).trim();
      var uploadedFile = DriveApp.getFileById(fId);
      try {
        uploadedFile.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
      } catch (shareErr) {}
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        fileId: fId,
        fileName: uploadedFile.getName(),
        fileUrl: "https://drive.google.com/file/d/" + fId + "/view?usp=sharing",
        downloadUrl: "https://drive.google.com/uc?export=download&id=" + fId
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 3. Handle Delete Request from NoteBase Admin / Coordinator
    if (data.action === 'delete') {
      if (!data.fileId || String(data.fileId).trim() === "") {
        return ContentService.createTextOutput(JSON.stringify({
          success: false,
          error: "Missing fileId for deletion"
        })).setMimeType(ContentService.MimeType.JSON);
      }
      var targetId = String(data.fileId).trim();
      var targetFile = DriveApp.getFileById(targetId);
      try {
        targetFile.setSharing(DriveApp.Access.PRIVATE, DriveApp.Permission.NONE);
      } catch (shareErr) {}
      try {
        var parents = targetFile.getParents();
        while (parents.hasNext()) {
          parents.next().removeFile(targetFile);
        }
      } catch (parentErr) {}
      targetFile.setTrashed(true);
      return ContentService.createTextOutput(JSON.stringify({
        success: true,
        deleted: true,
        deletedFileId: targetId
      })).setMimeType(ContentService.MimeType.JSON);
    }

    // 4. Small-File Base64 Fallback
    var decoded = Utilities.base64Decode(data.base64);
    var blob = Utilities.newBlob(decoded, data.mimeType || 'application/pdf', data.fileName || 'document.pdf');
    var folder = resolveTargetFolder(data.folderId);
    var file = folder.createFile(blob);
    var fileId = file.getId();
    var fileName = file.getName();

    try {
      file.setSharing(DriveApp.Access.ANYONE_WITH_LINK, DriveApp.Permission.VIEW);
    } catch (shareErr) {}

    return ContentService.createTextOutput(JSON.stringify({
      success: true,
      fileId: fileId,
      fileName: fileName,
      fileUrl: "https://drive.google.com/file/d/" + fileId + "/view?usp=sharing",
      downloadUrl: "https://drive.google.com/uc?export=download&id=" + fileId
    })).setMimeType(ContentService.MimeType.JSON);
  } catch (err) {
    return ContentService.createTextOutput(JSON.stringify({
      success: false,
      error: err.toString()
    })).setMimeType(ContentService.MimeType.JSON);
  }
}

function doGet(e) {
  return ContentService.createTextOutput(JSON.stringify({
    status: "online",
    message: "Google Drive Upload Web App (Direct 500MB Ready) is active."
  })).setMimeType(ContentService.MimeType.JSON);
}
```

5. Left sidebar **Project Settings (⚙️)** → **Script properties** → **Add script property** par click karein:
   - Property: `NOTEBASE_SCRIPT_SECRET`
   - Value: Ek random 32+ char secret (jo Vercel par `GOOGLE_DRIVE_SCRIPT_SECRET` env var me bhi same set karna hoga).
6. Top-right **Deploy** → **New deployment** par click karein:
   - Type: **Web app**
   - Execute as: **Me**
   - Who has access: **Anyone**
7. **Deploy** par click karke permission allow karein (**Advanced → Go to project → Allow**).
8. Jo **Web app URL** mile (jo `https://script.google.com/macros/s/.../exec` jaisi hogi), usko copy karein.

---

## Step 2: Vercel Me New Drive Add Karein (Recommended & Inspect-Safe)

1. Apne **Vercel Dashboard** → Project → **Settings** → **Environment Variables** kholein.
2. **Drive 2** add karne ke liye ye variables add karein *(Purani `GOOGLE_DRIVE_WEBHOOK_URL` ko bilkul DELETE ya CHANGE nahi karna hai!)*:

| Variable Name | Value | Required |
|---|---|---|
| `GOOGLE_DRIVE_2_WEBHOOK_URL` | Nayi Apps Script Web App URL (`.../exec`) | **Yes** |
| `GOOGLE_DRIVE_2_FOLDER_ID` | Nayi Drive ka Folder ID | Optional |
| `GOOGLE_DRIVE_2_NAME` | Jaise `Drive 2` ya `Drive 2 (Backup)` | Optional |

*(Aage jab Drive 2 bhi bhar jaye, to same pattern se `GOOGLE_DRIVE_3_WEBHOOK_URL`, `GOOGLE_DRIVE_3_FOLDER_ID`, `GOOGLE_DRIVE_3_NAME`, phir `GOOGLE_DRIVE_4_...` unlimited add kar sakte hain.)*

3. Variables save karne ke baad Vercel → **Deployments** me ja kar latest deployment par **Redeploy** kar dein.

> **Alternative Instant Method (Bina Redeploy Ke):**
> Admin Panel → **Statistics** → **+ Add New Drive** → **Direct Server Save** tab me ja kar Drive Name, Web App URL, aur Folder ID daal kar save kar sakte hain. Ye server database me save hota hai aur browser inspect me kabhi nahi dikhta.

---

## Step 3: Admin Panel Me Active Upload Drive Select Karein

1. Admin Panel login karke sidebar se **Statistics** kholein.
2. **Registered Google Drives** list me aapki purani `Drive 1 (Primary)` aur nayi `Drive 2` dono dikhengi.
3. Nayi drive par pehle **Test** button daba kar verify kar lein ki test PDF upload ho rahi hai.
4. Ab nayi drive ke saamne **Use for New Uploads** button par click karein.

Bas itna karte hi:
- Nayi drive par **`Active Upload Drive`** badge lag jayega.
- Iske baad koi bhi Coordinator ya Admin jab file upload karega, wo sidha **Drive 2** me save hogi.
- Purani **Drive 1** ki saari files Students aur Coordinators ke liye pehle ki tarah chalti rahengi (aur agar koi purani file delete karega to server automatic sahi Drive se delete kar dega).
