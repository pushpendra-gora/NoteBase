# Preserve JavascriptInterface methods exposed to NoteBase WebView
-keepattributes JavascriptInterface
-keep class com.notebase.student.MainActivity$NoteBaseBridge {
    @android.webkit.JavascriptInterface <methods>;
}
