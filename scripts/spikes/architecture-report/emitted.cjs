module.exports = {
  options: {
    skipAnalysisNotInRules: false,
    exclude: "\\.d\\.[cm]?ts$",
    doNotFollow: { path: "(^|/)node_modules/" },
    enhancedResolveOptions: {
      conditionNames: ["import", "node", "default"],
      exportsFields: ["exports"],
      extensions: [".js", ".mjs", ".cjs", ".json", ".node"],
    },
  },
};
