pluginManagement {
    repositories {
        google()
        mavenCentral()
    }
}

dependencyResolutionManagement {
    repositoriesMode = RepositoriesMode.FAIL_ON_PROJECT_REPOS
    repositories {
        google()
        mavenCentral()
    }
}

rootProject.name = "whaleshark"

include(":app")

include(":connection")

include(":protocol")

include(":sessions")

include(":dictation")

include(":setup")

include(":watch")

include(":forge")

include(":saved")

include(":computers")

include(":hub")
