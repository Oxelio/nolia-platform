import { defineConfig } from "vite";
export default defineConfig({
  build: {
    minify: false,
    modulePreload: false,
    rollupOptions: {
      input: {
        index: "index.html",
        screen: "src/private-page.ts",
        routing: "@nolia/agent-routing",
      },
      preserveEntrySignatures: "strict",
      output: { entryFileNames: "assets/[name].js" },
    },
  },
});
