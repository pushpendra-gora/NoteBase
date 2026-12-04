# Preserve only explicitly annotated JavascriptInterface methods exposed to NoteBase WebView
-keepattributes JavascriptInterface
-keepclassmembers class com.notebase.student.MainActivity$NoteBaseBridge {
    @android.webkit.JavascriptInterface <methods>;
}
-keepnames class com.notebase.student.MainActivity$NoteBaseBridge
