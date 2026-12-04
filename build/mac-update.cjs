const { execFileSync } = require("node:child_process");
const { join } = require("node:path");

module.exports = function makeMacUpdateHelper(context) {
  if (context.electronPlatformName !== "darwin") return;
  const resources = join(context.appOutDir, `${context.packager.appInfo.productFilename}.app`, "Contents", "Resources");
  execFileSync(
    "/usr/bin/xcrun",
    [
      "clang",
      "-Wall",
      "-Wextra",
      "-Werror",
      "-O2",
      "-mmacosx-version-min=12.0",
      "-arch",
      "arm64",
      "-arch",
      "x86_64",
      join(__dirname, "mac-swap.c"),
      "-o",
      join(resources, "squad-app-swap"),
    ],
    { stdio: "inherit" },
  );
};
