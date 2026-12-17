# iLFLIX

iLFLIX Android wrapper and existing Dark Liquid Glass web interface.

## Build APK
Push this project to the `main` branch on GitHub. GitHub Actions runs the Android debug build. Open the repository Actions tab, open the latest **Build iLFLIX APK** run, and download the `iLFLIX-debug-apk` artifact.

## Important backend note
The Express/MongoDB backend in `server/` must be deployed separately and the frontend API base URL must be configured to point to that deployment before account and catalog API calls can work in the installed app. The Loklok adapter currently supplies catalog/detail metadata only; it does not enable unauthorized streaming or downloads.
