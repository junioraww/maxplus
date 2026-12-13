import java.util.Properties
import java.io.FileInputStream

plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
    id("rust")
}

val tauriProperties = Properties().apply {
    val propFile = file("tauri.properties")
    if (propFile.exists()) {
        propFile.inputStream().use { load(it) }
    }
}

val isFdroid = project.hasProperty("fdroid") || System.getenv("FDROID") == "true"

android {
    compileSdk = 36
    namespace = "me.junioraww.max"
    defaultConfig {
        manifestPlaceholders["usesCleartextTraffic"] = "false"
        applicationId = "me.junioraww.max"
        minSdk = 28
        targetSdk = 36
        versionCode = tauriProperties.getProperty("tauri.android.versionCode", "1").toInt()
        versionName = tauriProperties.getProperty("tauri.android.versionName", "1.0")
    }

    flavorDimensions += listOf("distribution")
    productFlavors {
        create("foss") {
            dimension = "distribution"
            isDefault = true
            applicationId = "me.junioraww.max"
            buildConfigField("boolean", "USE_PUSHLESS_DAEMON", "true")
        }
        create("fcm") {
            dimension = "distribution"
            applicationId = "ru.oneme.app"
            buildConfigField("boolean", "USE_PUSHLESS_DAEMON", "false")
        }
    }
    
    buildFeatures {
      buildConfig = true
    }
    
    val isCI = System.getenv("CI") == "true"
    val ciStoreFilePath = System.getenv("ANDROID_KEYSTORE")
    val keystorePropertiesFile = rootProject.file("keystore.properties")
    val hasReleaseSigning = (isCI && !ciStoreFilePath.isNullOrBlank() && file(ciStoreFilePath).exists()) ||
        keystorePropertiesFile.exists()

    signingConfigs {
      if (hasReleaseSigning) {
        create("release") {
          if (isCI && !ciStoreFilePath.isNullOrBlank()) { // github actions
            keyAlias = System.getenv("ANDROID_KEY_ALIAS")
            keyPassword = System.getenv("ANDROID_KEY_PASSWORD")
            storePassword = System.getenv("ANDROID_KEYSTORE_PASSWORD")
            storeFile = file(ciStoreFilePath)
          } else { // using local keystore
            val keystoreProperties = Properties()
            keystorePropertiesFile.inputStream().use {
              keystoreProperties.load(it)
            }
            keyAlias = keystoreProperties["keyAlias"] as String
            keyPassword = keystoreProperties["password"] as String
            storePassword = keystoreProperties["password"] as String
            storeFile = file(keystoreProperties["storeFile"] as String)
          }
        }
      }
    }
	
    buildTypes {
        getByName("debug") {
            manifestPlaceholders["usesCleartextTraffic"] = "true"
            isDebuggable = true
            isJniDebuggable = true
            isMinifyEnabled = false
            packaging {                jniLibs.keepDebugSymbols.add("*/arm64-v8a/*.so")
                jniLibs.keepDebugSymbols.add("*/armeabi-v7a/*.so")
                jniLibs.keepDebugSymbols.add("*/x86/*.so")
                jniLibs.keepDebugSymbols.add("*/x86_64/*.so")
            }
        }
        getByName("release") {
            if (hasReleaseSigning) {
                signingConfig = signingConfigs.getByName("release")
            }
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(
                *fileTree(".") { include("**/*.pro") }
                    .plus(getDefaultProguardFile("proguard-android-optimize.txt"))
                    .toList().toTypedArray()
            )
        }
    }
    
    kotlinOptions {
        jvmTarget = "1.8"
    }
    
    buildFeatures {
        buildConfig = true
    }
}

rust {
    rootDirRel = "../../../"
}

dependencies {
    implementation("androidx.webkit:webkit:1.6.1")
    implementation("androidx.appcompat:appcompat:1.6.1")
    implementation("com.google.android.material:material:1.8.0")
    implementation("androidx.work:work-runtime-ktx:2.9.1")
    if (!isFdroid) {
        "fcmImplementation"("com.google.firebase:firebase-messaging:23.4.1")
    }
    testImplementation("junit:junit:4.13.2")
    androidTestImplementation("androidx.test.ext:junit:1.1.4")
    androidTestImplementation("androidx.test.espresso:espresso-core:3.5.0")
}

configurations.matching { it.name.startsWith("foss") }.configureEach {
    exclude(group = "com.google.firebase")
    exclude(group = "com.google.android.gms")
}

configurations.all {
    resolutionStrategy {
        force("androidx.core:core:1.15.0")
        force("androidx.core:core-ktx:1.15.0")
    }
}

tasks.register<Exec>("generateDecoyIcons") {
    val script = rootProject.file("../../../tools/generate_decoy_icons.py")
    if (script.exists()) {
        commandLine("python3", script.absolutePath)
    } else {
        commandLine("echo", "decoy generator not found")
    }
}

tasks.named("preBuild") {
    dependsOn("generateDecoyIcons")
}

apply(from = "tauri.build.gradle.kts")

if (!isFdroid && file("google-services.json").exists()) {
    val isFcmBuild = gradle.startParameter.taskNames.any { it.contains("Fcm", ignoreCase = true) }
    val isFossOnly = gradle.startParameter.taskNames.isNotEmpty() && gradle.startParameter.taskNames.all { it.contains("Foss", ignoreCase = true) }
    if (isFcmBuild || !isFossOnly) {
        apply(plugin = "com.google.gms.google-services")
    }
}