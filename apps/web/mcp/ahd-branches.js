"use strict";

/** Work goes to development, or to the branch of a version still being built: release/X.Y.Z. */
function isAhdBase(branch) {
  if (branch === "development") return true;
  const [folder, version, ...rest] = String(branch || "").split("/");
  const parts = String(version || "").split(".");
  return folder === "release" && !rest.length && parts.length === 3 &&
    parts.every(part => part.length > 0 && part.length < 5 && [...part].every(c => "0123456789".includes(c)));
}

module.exports = { isAhdBase };
