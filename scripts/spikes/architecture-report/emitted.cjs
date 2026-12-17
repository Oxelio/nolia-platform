module.exports = {
  options: {
    skipAnalysisNotInRules: false,
    exclude: String.raw`\.d\.[cm]?ts$`,
    doNotFollow: { path: "(^|/)node_modules/" },
    enhancedResolveOptions: {
      conditionNames: ["import", "node", "default"],
      exportsFields: ["exports"],
      extensions: [".js", ".mjs", ".cjs", ".json", ".node"],
    },
  },
};
