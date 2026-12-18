module.exports = {
  options: {
    skipAnalysisNotInRules: false,
    doNotFollow: { path: "(^|/)node_modules/" },
    tsPreCompilationDeps: "specify",
    enhancedResolveOptions: {
      conditionNames: ["types", "import", "node", "default"],
      exportsFields: ["exports"],
    },
  },
};
