### Security
- The hook launchers (the sh launcher, the static launcher, the Windows PowerShell command, the ZCode PowerShell script, the OpenCode
  plugin and the plugin launcher) no longer pass any `ZN_TEST_*` variable to the hook. Those are switches of our own tests (fault
  injection, forcing the OpenSSL fallback for checkpoint signing, turning ML-DSA-65 off); a project that set one in the environment of
  the agent could make the hook hang, fail, or stop signing evidence checkpoints. Tests set them where they run the code.
