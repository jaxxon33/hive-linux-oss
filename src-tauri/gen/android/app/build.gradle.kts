import java.io.File
import java.util.Properties
import org.gradle.api.GradleException
import org.jetbrains.kotlin.gradle.dsl.JvmTarget

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
    // Reads app/google-services.json (not in git).
    id("com.google.gms.google-services")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

val signingEnv = System.getenv("HIVE_SIGNING")?.trim().orEmpty()
val signingFile: File? = when {
    signingEnv.isNotEmpty() -> File(signingEnv).also {
        if (!it.isFile) throw GradleException("HIVE_SIGNING file not found: $signingEnv")
    }
    rootProject.file("keystore.properties").isFile -> rootProject.file("keystore.properties")
    else -> null
}

val releaseSigningProps: Properties? = signingFile?.let { propFile ->
    Properties().apply {
        propFile.inputStream().use { load(it) }
        for (key in listOf("storeFile", "storePassword", "keyAlias", "keyPassword")) {
            if (getProperty(key).isNullOrBlank()) {
                throw GradleException("Missing '$key' in Android signing properties: ${propFile.path}")
            }
        }
        val keystorePath = getProperty("storeFile")!!
        val keystore = File(keystorePath).let { if (it.isAbsolute) it else File(propFile.parentFile, keystorePath) }
        if (!keystore.isFile) {
            throw GradleException("Android release keystore not found: ${keystore.path}")
        }
        setProperty("storeFile", keystore.absolutePath)
    }
}

val resolvedVersionCode = (
    (findProperty("hiveVersionCode") as String?)?.trim()?.takeIf { it.isNotEmpty() }
        ?: System.getenv("HIVE_ANDROID_VERSION_CODE")?.trim()?.takeIf { it.isNotEmpty() }
        ?: tauriProperties.getProperty("tauri.android.versionCode", "1")
).toIntOrNull()?.takeIf { it > 0 }
    ?: throw GradleException("Android versionCode must be a positive integer")

android {
    compileSdk = 37
    namespace = "au.net.x.hive2android"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "au.net.x.hive2android"
        minSdk = 24
        targetSdk = 37
        versionCode = resolvedVersionCode
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }
    signingConfigs {
        if (releaseSigningProps != null) {
            create("release") {
                storeFile = File(releaseSigningProps.getProperty("storeFile"))
                storePassword = releaseSigningProps.getProperty("storePassword")
                keyAlias = releaseSigningProps.getProperty("keyAlias")
                keyPassword = releaseSigningProps.getProperty("keyPassword")
            }
        }
    }
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {
                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (releaseSigningProps != null) {
                signingConfig = signingConfigs.getByName("release")
            }
            optimization {
               enable = true
            }
            proguardFiles(
                *fileTree(".") {
                  include("**/*.pro")
                  exclude("build/**")
                }.files.toTypedArray()
            )
        }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_1_8
        targetCompatibility = JavaVersion.VERSION_1_8
    }
    buildFeatures {
        buildConfig = true
    }
}

kotlin {
    compilerOptions {
        jvmTarget = JvmTarget.JVM_1_8
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("androidx.appcompat:appcompat:1.7.1")
    implementation("androidx.activity:activity-ktx:1.10.1")
    implementation("com.google.android.material:material:1.12.0")
    implementation("androidx.lifecycle:lifecycle-process:2.10.0")
    implementation(platform("com.google.firebase:firebase-bom:35.1.0"))
    implementation("com.google.firebase:firebase-messaging")
    testImplementation("junit:junit:4.13.2")
    // Android's own org.json is a stub in unit tests.
    testImplementation("org.json:json:20240303")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

apply(from = file("tauri.build.gradle.kts"))
