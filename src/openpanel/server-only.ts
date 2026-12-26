// What a browser build gets in place of the server entry point. It exports nothing, so an import
// from it fails the build, and it throws if a tool lets it through.
throw new Error(
  "@lyrolab/analytics/openpanel/server holds credentials and must not be imported in a browser",
)

export {}
