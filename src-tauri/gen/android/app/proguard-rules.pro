# Add project specific ProGuard rules here.
# You can control the set of applied configuration files using the
# proguardFiles setting in build.gradle.
#
# For more details, see
#   http://developer.android.com/guide/developing/tools/proguard.html

# If your project uses WebView with JS, uncomment the following
# and specify the fully qualified class name to the JavaScript interface
# class:
#-keepclassmembers class fqcn.of.javascript.interface.for.webview {
#   public *;
#}

# The page calls these by name.
-keepclassmembers class au.net.x.hive2android.** {
  @android.webkit.JavascriptInterface <methods>;
}

# Preserve source file and line numbers for Google Play Console crash deobfuscation.
-keepattributes SourceFile,LineNumberTable
-renamesourcefileattribute SourceFile