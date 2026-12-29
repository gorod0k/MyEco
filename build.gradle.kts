import java.util.Base64

plugins {
    id("com.android.application") version "8.9.1"
    id("org.jetbrains.kotlin.android") version "2.1.10"
}

val runNum = System.getenv("GITHUB_RUN_NUMBER")?.toIntOrNull() ?: 2
val appVersionCode = maxOf(2, runNum)

android {
    namespace = "com.myeco.app"
    compileSdk = 35

    defaultConfig {
        applicationId = "com.myeco.app"
        minSdk = 26
        targetSdk = 35
        versionCode = appVersionCode
        versionName = "0.3.$appVersionCode"
    }

    signingConfigs {
        val ksB64 = System.getenv("KEYSTORE_BASE64")
        if (!ksB64.isNullOrBlank()) {
            create("persistent") {
                val ksFile = file("${layout.buildDirectory.get().asFile}/release.keystore")
                ksFile.parentFile.mkdirs()
                ksFile.writeBytes(Base64.getMimeDecoder().decode(ksB64.trim()))
                storeFile = ksFile
                storePassword = System.getenv("KEYSTORE_PASSWORD")
                keyAlias = System.getenv("KEY_ALIAS")
                keyPassword = System.getenv("KEY_PASSWORD")
            }
        }
    }

    buildTypes {
        debug {
            val persistent = signingConfigs.findByName("persistent")
            if (persistent != null) signingConfig = persistent
        }
        release {
            isMinifyEnabled = false
            val persistent = signingConfigs.findByName("persistent")
            if (persistent != null) signingConfig = persistent
        }
    }

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }

    kotlinOptions {
        jvmTarget = "17"
    }

    sourceSets {
        getByName("main") {
            manifest.srcFile("AndroidManifest.xml")
            java.setSrcDirs(listOf("src"))
            res.setSrcDirs(listOf("res"))
        }
    }
}

dependencies {
    implementation("androidx.core:core-ktx:1.15.0")
    implementation("androidx.exifinterface:exifinterface:1.3.7")
    implementation("androidx.heifwriter:heifwriter:1.2.0")
    implementation("androidx.webkit:webkit:1.14.0")
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-android:1.9.0")
    implementation("androidx.work:work-runtime-ktx:2.10.0")
    implementation("net.lingala.zip4j:zip4j:2.11.6")
}
