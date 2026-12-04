import groovy.json.JsonSlurper
import java.util.Properties

plugins {
    alias(libs.plugins.android.application)
    alias(libs.plugins.kotlin.android)
    alias(libs.plugins.kotlin.compose)
    alias(libs.plugins.kotlin.serialization)
    alias(libs.plugins.ksp)
}

// Room schemas are committed so every migration can be verified.
ksp { arg("room.schemaLocation", "$projectDir/schemas") }

val repoRoot: File = rootProject.projectDir.parentFile
val appVersion = rootProject.file("VERSION").readText().trim()
val keystoreFile = rootProject.file("keystore.properties")

// ── Shared i18n → Android string resources ─────────────────────────────────
// Native UI text lives in i18n/locales/<code>/android.json (never hardcoded).
// Keys are flattened with "_" ("server.state.running" → server_state_running);
// {{name}} placeholders become positional %n$s in order of first appearance.
val i18nDir = File(repoRoot, "i18n/locales")
val genResDir = layout.buildDirectory.dir("generated/i18n/res")
val pluralKeys = setOf("zero", "one", "two", "few", "many", "other")

fun androidEscape(s: String): String {
    val names = mutableListOf<String>()
    var t = Regex("""\{\{\s*(\w+)\s*\}\}""").replace(s) { m ->
        val n = m.groupValues[1]
        if (n !in names) names += n
        "\u0001${names.indexOf(n) + 1}\u0002"
    }
    t = t.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")
        .replace("\\", "\\\\").replace("'", "\\'").replace("\"", "\\\"")
        .replace("\n", "\\n").replace("%", "%%")
    if (t.startsWith("@") || t.startsWith("?")) t = "\\" + t
    return Regex("\u0001(\\d+)\u0002").replace(t) { "%" + it.groupValues[1] + "\$s" }
}

fun flattenJson(prefix: String, v: Any?, acc: MutableMap<String, Any?>) {
    if (v is Map<*, *>) {
        if (v.isNotEmpty() && v.keys.all { it in pluralKeys }) acc[prefix] = v
        else v.forEach { (k, x) -> flattenJson(if (prefix.isEmpty()) "$k" else "${prefix}_$k", x, acc) }
    } else acc[prefix] = v
}

val generateStrings by tasks.registering {
    inputs.dir(i18nDir)
    outputs.dir(genResDir)
    doLast {
        val out = genResDir.get().asFile
        out.deleteRecursively()
        i18nDir.listFiles()!!.filter { File(it, "android.json").isFile }.forEach { lang ->
            val acc = linkedMapOf<String, Any?>()
            flattenJson("", JsonSlurper().parse(File(lang, "android.json"), "UTF-8"), acc)
            val dir = File(out, if (lang.name == "en") "values" else "values-${lang.name}")
            dir.mkdirs()
            val sb = StringBuilder()
            sb.append("<?xml version=\"1.0\" encoding=\"utf-8\"?>\n")
            sb.append("<!-- Generated from i18n/locales/${lang.name}/android.json. Do not edit. -->\n<resources>\n")
            acc.forEach { (k, v) ->
                if (v is Map<*, *>) {
                    sb.append("    <plurals name=\"$k\">\n")
                    v.forEach { (q, s) -> sb.append("        <item quantity=\"$q\">${androidEscape(s.toString())}</item>\n") }
                    sb.append("    </plurals>\n")
                } else {
                    sb.append("    <string name=\"$k\">${androidEscape(v.toString())}</string>\n")
                }
            }
            sb.append("</resources>\n")
            File(dir, "strings.xml").writeText(sb.toString(), Charsets.UTF_8)
        }
        // Per-app language list (Android 13+ settings), discovered from the i18n folders.
        val xml = File(out, "xml").apply { mkdirs() }
        val langs = i18nDir.listFiles()!!.filter { File(it, "android.json").isFile }.map { it.name }.sorted()
        val nl = "\n"
        File(xml, "locales_config.xml").writeText(
            "<?xml version=\"1.0\" encoding=\"utf-8\"?>$nl<locale-config xmlns:android=\"http://schemas.android.com/apk/res/android\">$nl" +
                langs.joinToString("") { "    <locale android:name=\"$it\" />$nl" } + "</locale-config>$nl",
        )
    }
}

/**
 * "en:English:English|hi:हिन्दी:Hindi" (code:nativeName:englishName) from i18n/locales/<code>/meta.json,
 * for the language picker ("हिन्दी (Hindi)"; English alone when both names are equal).
 */
val i18nLanguages: String = File(repoRoot, "i18n/locales").listFiles()!!
    .filter { File(it, "android.json").isFile }.sortedBy { it.name }
    .joinToString("|") { d ->
        val meta = JsonSlurper().parse(File(d, "meta.json"), "UTF-8") as Map<*, *>
        listOf(d.name, meta["nativeName"] ?: d.name, meta["name"] ?: d.name).joinToString(":") { it.toString().replace(Regex("[:|\"\\\\]"), "") }
    }

// ── Web UI bundle: every theme's production build web/<theme>/dist → assets/webui/<theme>/ ──
// indigo is the default theme and must exist; other themes are bundled when their dist is built.
val webRoot = File(repoRoot, "web")
val webAssetsDir = layout.buildDirectory.dir("generated/webui/assets")
val webThemeDists: List<File> = (webRoot.listFiles() ?: emptyArray())
    .filter { File(it, "dist/index.html").isFile }.sortedBy { it.name }.map { File(it, "dist") }
val bundleWebUi by tasks.registering(Sync::class) {
    webThemeDists.forEach { dist -> from(dist) { exclude("**/*.map"); into(dist.parentFile.name) } }
    into(webAssetsDir.map { it.dir("webui") })
    doFirst {
        if (!File(webRoot, "indigo/dist/index.html").isFile) {
            throw GradleException("web/indigo/dist/index.html missing. Run 'npm run build' in web/indigo/ (or android/scripts/build.ps1).")
        }
    }
}

android {
    namespace = "com.lanova.host"
    compileSdk = 35
    buildToolsVersion = "35.0.0"

    defaultConfig {
        applicationId = "com.lanova.host"
        minSdk = 26
        targetSdk = 35
        val (ma, mi, pa) = appVersion.split(".").map { it.toInt() }
        versionCode = ma * 10000 + mi * 100 + pa
        versionName = appVersion
        buildConfigField("String", "APP_VERSION", "\"$appVersion\"")
        buildConfigField("String", "LANGUAGES", "\"$i18nLanguages\"")
    }

    flavorDimensions += "access"
    productFlavors {
        // Play-compatible: Storage Access Framework only.
        create("play") { dimension = "access" }
        // Sideload: adds MANAGE_EXTERNAL_STORAGE (All files access).
        create("full") {
            dimension = "access"
            applicationIdSuffix = ".full"
            versionNameSuffix = "-full"
        }
    }

    signingConfigs {
        if (keystoreFile.isFile) {
            create("release") {
                val p = Properties().apply { keystoreFile.inputStream().use { load(it) } }
                storeFile = file(p.getProperty("storeFile"))
                storePassword = p.getProperty("storePassword")
                keyAlias = p.getProperty("keyAlias")
                keyPassword = p.getProperty("keyPassword")
            }
        }
    }

    buildTypes {
        release {
            isMinifyEnabled = true
            isShrinkResources = true
            proguardFiles(getDefaultProguardFile("proguard-android-optimize.txt"), "proguard-rules.pro")
            // Android refuses unsigned APKs ("package appears to be invalid"). Without keystore.properties the
            // release is signed with this machine's debug key so it still installs; the build script names it
            // "-localsigned". Publish only builds signed with the real release key.
            signingConfig = signingConfigs.findByName("release") ?: signingConfigs.getByName("debug")
        }
    }

    sourceSets["main"].res.srcDir(genResDir)
    sourceSets["main"].assets.srcDir(webAssetsDir)
    // MigrationTestHelper (Robolectric) reads the exported schemas from the merged debug assets; release builds never contain them.
    sourceSets["debug"].assets.srcDir("$projectDir/schemas")

    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
    packaging {
        resources.excludes += setOf("META-INF/INDEX.LIST", "META-INF/io.netty.versions.properties", "META-INF/{AL2.0,LGPL2.1}")
    }
    testOptions.unitTests.isReturnDefaultValues = true
    testOptions.unitTests.isIncludeAndroidResources = true
    buildFeatures {
        compose = true
        buildConfig = true
    }
}

tasks.named("preBuild") { dependsOn(generateStrings, bundleWebUi) }

dependencies {
    implementation(libs.androidx.core.ktx)
    implementation(libs.androidx.activity.compose)
    implementation(libs.androidx.lifecycle.runtime)
    implementation(platform(libs.compose.bom))
    implementation(libs.compose.ui)
    implementation(libs.compose.material3)
    implementation(libs.compose.icons.core)
    implementation(libs.compose.ui.tooling.preview)
    debugImplementation(libs.compose.ui.tooling)
    implementation(libs.kotlinx.serialization.json)
    implementation(libs.ktor.server.core)
    implementation(libs.ktor.server.cio)
    implementation(libs.zxing.core)
    runtimeOnly(libs.slf4j.nop) // server logging arrives with the log viewer (stage 7)
    implementation(libs.androidx.appcompat)
    implementation(libs.work.runtime)
    implementation(libs.room.runtime)
    implementation(libs.room.ktx)
    ksp(libs.room.compiler)
    implementation(libs.bouncycastle) // Argon2id, same hash format as the desktop host
    testImplementation(libs.junit)
    testImplementation(libs.robolectric)
    testImplementation(libs.androidx.test.core)
    testImplementation(libs.room.testing)
    testImplementation(libs.ktor.server.test.host)
}
