plugins {
    id("com.android.library") version "8.7.2" apply false
    kotlin("jvm") version "2.0.21"
}

group = "dev.anyagent"
version = "1.0.0"

repositories {
    mavenCentral()
}

dependencies {
    implementation("org.jetbrains.kotlinx:kotlinx-coroutines-core:1.9.0")
    implementation("org.json:json:20240303")
    testImplementation(kotlin("test"))
}

kotlin {
    jvmToolchain(17)
}
