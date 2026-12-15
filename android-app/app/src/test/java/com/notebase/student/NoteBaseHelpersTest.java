package com.notebase.student;

import org.junit.Test;

import java.nio.charset.StandardCharsets;

import static org.junit.Assert.assertEquals;
import static org.junit.Assert.assertFalse;
import static org.junit.Assert.assertNull;
import static org.junit.Assert.assertTrue;

public class NoteBaseHelpersTest {

    @Test
    public void extractGoogleDriveFileId_handlesAllFormats() {
        assertEquals(
                "1AbCDef23_45xYz",
                PdfCacheManager.extractGoogleDriveFileId("gdrive://1AbCDef23_45xYz")
        );
        assertEquals(
                "1AbCDef23_45xYz",
                PdfCacheManager.extractGoogleDriveFileId("https://drive.google.com/file/d/1AbCDef23_45xYz/view?usp=sharing")
        );
        assertEquals(
                "1AbCDef23_45xYz",
                PdfCacheManager.extractGoogleDriveFileId("https://drive.google.com/open?id=1AbCDef23_45xYz")
        );
        assertNull(PdfCacheManager.extractGoogleDriveFileId("https://example.com/notes.pdf"));
    }

    @Test
    public void resolveDirectDownloadUrl_convertsDriveAndKeepsDirectPdf() {
        assertEquals(
                "https://drive.usercontent.google.com/download?id=abc_123&export=download&confirm=t",
                PdfCacheManager.resolveDirectDownloadUrl("https://drive.google.com/file/d/abc_123/preview")
        );
        assertEquals(
                "https://cdn.college.edu/dsa-notes.pdf",
                PdfCacheManager.resolveDirectDownloadUrl("https://cdn.college.edu/dsa-notes.pdf")
        );
    }

    @Test
    public void containsPdfSignature_detectsValidPdfAndRejectsHtml() {
        byte[] validPdf = "%PDF-1.7\n1 0 obj".getBytes(StandardCharsets.US_ASCII);
        byte[] paddedPdf = "  %PDF-1.4\r\n".getBytes(StandardCharsets.US_ASCII);
        byte[] htmlResponse = "<!DOCTYPE html><html>Sign in</html>".getBytes(StandardCharsets.US_ASCII);

        assertTrue(PdfCacheManager.containsPdfSignature(validPdf, validPdf.length));
        assertTrue(PdfCacheManager.containsPdfSignature(paddedPdf, paddedPdf.length));
        assertFalse(PdfCacheManager.containsPdfSignature(htmlResponse, htmlResponse.length));
    }

    @Test
    public void sanitizeDocId_preventsPathTraversal() {
        String clean = PdfCacheManager.sanitizeDocId("../../etc/passwd?a=1");
        assertFalse(clean.contains("/"));
        assertFalse(clean.contains("\\"));
        assertEquals("doc-123_abc", PdfCacheManager.sanitizeDocId("doc-123_abc"));
    }

    @Test
    public void sanitizeDownloadFilename_appendsPdfAndStripsForbiddenChars() {
        assertEquals("DSA_Unit_1.pdf", PdfCacheManager.sanitizeDownloadFilename("DSA:Unit/1"));
        assertEquals("os-pyq-2025.pdf", PdfCacheManager.sanitizeDownloadFilename("os-pyq-2025.PDF").toLowerCase().equals("os-pyq-2025.pdf") ? "os-pyq-2025.pdf" : "");
        assertEquals("diagram.png", PdfCacheManager.sanitizeDownloadFilename("diagram.png"));
        assertEquals("notes.html", PdfCacheManager.sanitizeDownloadFilename("notes.html"));
        assertEquals("slides.pptx", PdfCacheManager.sanitizeDownloadFilename("slides.pptx"));
        assertEquals("sheet.xlsx", PdfCacheManager.sanitizeDownloadFilename("sheet.xlsx"));
        assertEquals("records.csv", PdfCacheManager.sanitizeDownloadFilename("records.csv"));
        assertEquals("readme.txt", PdfCacheManager.sanitizeDownloadFilename("readme.txt"));
        assertEquals(
                "slides.pptx",
                PdfCacheManager.sanitizeDownloadFilename(
                        "slides",
                        "application/vnd.openxmlformats-officedocument.presentationml.presentation"
                )
        );
        assertEquals(
                "sheet.xlsx",
                PdfCacheManager.sanitizeDownloadFilename(
                        "sheet",
                        "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                )
        );
        assertEquals("notes.txt", PdfCacheManager.sanitizeDownloadFilename("notes", "text/plain"));
        assertFalse(PdfCacheManager.sanitizeDownloadFilename("NoteBase-Student.apk").toLowerCase().endsWith(".apk"));
        assertEquals("NoteBase_Document.pdf", PdfCacheManager.sanitizeDownloadFilename("..."));
        assertEquals("NoteBase_Document.pdf", PdfCacheManager.sanitizeDownloadFilename("   "));
        assertEquals("NoteBase_Document.png", PdfCacheManager.sanitizeDownloadFilename(null, "image/png"));
        assertEquals("NoteBase_Document.html", PdfCacheManager.sanitizeDownloadFilename("   ", "text/html; charset=utf-8"));
        String longDottedTitle = "Unit 1.2 - " + "A".repeat(140);
        String sanitizedLong = PdfCacheManager.sanitizeDownloadFilename(longDottedTitle);
        assertTrue(sanitizedLong.length() <= 125);
        assertTrue(sanitizedLong.endsWith(".pdf"));
    }

    @Test
    public void isAllowedDownloadSourceUrl_enforcesHttpsAndAllowlistedHosts() {
        assertTrue(PdfCacheManager.isAllowedDownloadSourceUrl("https://drive.google.com/uc?export=download&id=abc"));
        assertTrue(PdfCacheManager.isAllowedDownloadSourceUrl("https://drive.usercontent.google.com/download?id=abc"));
        assertTrue(PdfCacheManager.isAllowedDownloadSourceUrl("https://notebase-sigma.vercel.app/sample.pdf"));
        assertFalse(PdfCacheManager.isAllowedDownloadSourceUrl("http://drive.google.com/uc?id=abc"));
        assertFalse(PdfCacheManager.isAllowedDownloadSourceUrl("https://notebase-sigma.vercel.app@evil.com/file.pdf"));
        assertFalse(PdfCacheManager.isAllowedDownloadSourceUrl("https://evil.com/payload.pdf"));
        assertFalse(PdfCacheManager.isAllowedDownloadSourceUrl("http://169.254.169.254/latest/meta-data/"));
    }

    @Test
    public void isAllowedWebViewHost_blocksHttpUserInfoAndExternalHosts() {
        assertTrue(MainActivity.isAllowedWebViewHost("https://notebase-sigma.vercel.app/"));
        assertTrue(MainActivity.isAllowedWebViewHost("https://drive.google.com/file/d/abc/preview"));
        assertFalse(MainActivity.isAllowedWebViewHost("https://accounts.google.com/o/oauth2/auth"));
        assertFalse(MainActivity.isAllowedWebViewHost("http://notebase-sigma.vercel.app/"));
        assertFalse(MainActivity.isAllowedWebViewHost("https://notebase-sigma.vercel.app@evil.com/"));
        assertFalse(MainActivity.isAllowedWebViewHost("file:///etc/hosts"));
        assertFalse(MainActivity.isAllowedWebViewHost("javascript:alert(1)"));
        assertFalse(MainActivity.isAllowedWebViewHost("https://evil.com/"));
    }

    @Test
    public void isRootPortalUrl_distinguishesStudentAndCoordinatorRootsAndRejectsEvilHosts() {
        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/", false));
        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app", false));
        assertFalse(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/results?year=1st", false));
        assertFalse(MainActivity.isRootPortalUrl("https://evil.com/", false));

        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/coordinator", true));
        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/coordinator/dashboard?branch=CSE", true));
        assertFalse(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/", true));
        assertFalse(MainActivity.isRootPortalUrl("https://evil.com/coordinator", true));

        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/admin", false, true));
        assertFalse(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/", false, true));
        assertFalse(MainActivity.isRootPortalUrl("https://evil.com/admin", false, true));
    }

    @Test
    public void extractYouTubeVideoId_handlesWatchShortEmbedShortsLive() {
        assertEquals("dQw4w9WgXcQ", MainActivity.extractYouTubeVideoId("https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=12s"));
        assertEquals("dQw4w9WgXcQ", MainActivity.extractYouTubeVideoId("https://youtu.be/dQw4w9WgXcQ?si=xyz"));
        assertEquals("dQw4w9WgXcQ", MainActivity.extractYouTubeVideoId("https://www.youtube.com/embed/dQw4w9WgXcQ"));
        assertEquals("dQw4w9WgXcQ", MainActivity.extractYouTubeVideoId("https://www.youtube.com/shorts/dQw4w9WgXcQ"));
        assertEquals("dQw4w9WgXcQ", MainActivity.extractYouTubeVideoId("https://www.youtube.com/live/dQw4w9WgXcQ"));
        assertEquals("dQw4w9WgXcQ", MainActivity.extractYouTubeVideoId("vnd.youtube:dQw4w9WgXcQ"));
        assertNull(MainActivity.extractYouTubeVideoId("https://evil.com/?v=dQw4w9WgXcQ"));
        assertNull(MainActivity.extractYouTubeVideoId("https://example.com/not-youtube"));
    }

    @Test
    public void isRootPortalUrl_distinguishesStudentAndCoordinatorRoots() {
        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/", false));
        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app", false));
        assertFalse(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/results?year=1st", false));

        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/coordinator", true));
        assertTrue(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/coordinator/dashboard?branch=CSE", true));
        assertFalse(MainActivity.isRootPortalUrl("https://notebase-sigma.vercel.app/", true));
    }

    @Test
    public void resolveMimeTypesFromAcceptTypes_mapsExtensionsAndPreservesMimes() {
        String[] result = MainActivity.resolveMimeTypesFromAcceptTypes(
                new String[]{".pdf,.png,image/jpeg,.html,text/html,.pptx,.xlsx,.csv,.txt"}
        );
        assertEquals(8, result.length);
        assertEquals("application/pdf", result[0]);
        assertEquals("image/png", result[1]);
        assertEquals("image/jpeg", result[2]);
        assertEquals("text/html", result[3]);
        assertEquals("application/vnd.openxmlformats-officedocument.presentationml.presentation", result[4]);
        assertEquals("application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", result[5]);
        assertEquals("text/csv", result[6]);
        assertEquals("text/plain", result[7]);
    }

    @Test
    public void isTrustedOfficialReleaseApkUrl_andDownloadPageUrl_enforceScope() {
        assertTrue(MainActivity.isDownloadPageUrl("https://notebase-sigma.vercel.app/download"));
        assertTrue(MainActivity.isDownloadPageUrl("https://notebase-sigma.vercel.app/download?ref=app"));
        assertFalse(MainActivity.isDownloadPageUrl("https://notebase-sigma.vercel.app/results"));
        assertFalse(MainActivity.isDownloadPageUrl("https://evil.com/download"));

        assertTrue(MainActivity.isTrustedOfficialReleaseApkUrl(
                "https://github.com/pushpendra-gora/NoteBase/releases/download/v1.1.0/NoteBase-Student.apk"
        ));
        assertTrue(MainActivity.isTrustedOfficialReleaseApkUrl(
                "https://github.com/pushpendra-gora/NoteBase/raw/main/NoteBase-Student.apk"
        ));
        assertFalse(MainActivity.isTrustedOfficialReleaseApkUrl(
                "https://github.com/pushpendra-gora/NoteBase/releases/download/../../other/evil.apk"
        ));
        assertFalse(MainActivity.isTrustedOfficialReleaseApkUrl(
                "https://github.com/pushpendra-gora/NoteBase/archive/refs/heads/main.zip"
        ));
    }
}
