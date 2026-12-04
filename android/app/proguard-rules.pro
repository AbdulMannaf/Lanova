# kotlinx.serialization
-keepattributes *Annotation*, InnerClasses
-keepclassmembers class **$$serializer { *; }

# Ktor / coroutines on Android
-dontwarn java.lang.management.**
-dontwarn org.slf4j.**
-dontwarn io.ktor.**
-keep class io.ktor.server.cio.** { *; }
-keep class kotlinx.coroutines.** { *; }

# BouncyCastle: only Argon2 is used
-dontwarn org.bouncycastle.**
