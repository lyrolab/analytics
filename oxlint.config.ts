import { lyrolabFrontend } from "@lyrolab/frontend-shared/oxlint"
import { defineConfig } from "oxlint"

export default defineConfig({
  // The client is one closure over its state, so a length limit on functions does not fit it.
  ...lyrolabFrontend({ maxLinesPerFunction: false }),
  options: { reportUnusedDisableDirectives: "warn" },
})
