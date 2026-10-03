After deploying the cloud licensing server, copy this desktop_patch folder directly inside LensTranslate-Windows2.

Run from PowerShell:
  Set-ExecutionPolicy -Scope Process Bypass
  .\desktop_patch\APPLY_PRODUCTION_GATEWAY.ps1 -Url "https://YOUR-SERVICE.netlify.app"

This:
- keeps the persistent per-install device ID fix;
- bakes the public HTTPS gateway URL into the desktop app source;
- still allows LENS_TRANSLATE_GATEWAY_URL to temporarily override it for local tests;
- never stores the Lingvanex API key in the Windows app.

Then rebuild the Windows EXE using your normal build script.
