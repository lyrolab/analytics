import { lyrolabFrontend } from "@lyrolab/frontend-shared/oxlint"
import { defineConfig } from "oxlint"

export default defineConfig({
  ...lyrolabFrontend(),
  overrides: [
    {
      files: ["test/**"],
      // A test declares the small components it renders.
      rules: { "react/no-multi-comp": "off" },
    },
  ],
  options: { reportUnusedDisableDirectives: "warn" },
})
