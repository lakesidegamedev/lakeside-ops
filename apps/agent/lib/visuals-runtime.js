"use strict";

// The studio deployment points both agents at the same installed copy.
module.exports = process.env.KEIR_VISUALS_MODULE
  ? require(process.env.KEIR_VISUALS_MODULE)
  : require("./visuals");
