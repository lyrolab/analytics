// Packs the library, installs the tarball in throwaway projects and checks that its types and its
// imports work in each: an ES module server, two CommonJS servers and a bundled web app.
import { build } from "esbuild"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { build as viteBuild } from "vite"

const run = promisify(execFile)
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")

const CATALOG = `
const catalog = defineCatalog({
  "order.created": event({ emitter: "server", properties: { is_first: p.boolean() } }),
  "checkout.started": event({ emitter: "web" }),
})
`

const SERVER = `
import { createAnalyticsClient, defineCatalog, event, p } from "@lyrolab/analytics"
import {
  createOpenPanelServerAdapter,
  relayWebEvent,
  type RelayOutcome,
} from "@lyrolab/analytics/openpanel/server"
import { createTestAnalytics } from "@lyrolab/analytics/testing"
${CATALOG}
const adapter = createOpenPanelServerAdapter({
  apiUrl: "https://openpanel.example.com/api",
  clientId: "client-1",
  clientSecret: "secret-1",
  onError: (error) => { const reason: string = error.reason; void reason },
})
const client = createAnalyticsClient({ catalog, source: "server", adapter })
// Consent is unknown, so nothing leaves.
client.track("order.created", { is_first: true }, { userId: "user-1" })
// @ts-expect-error -- a web event is not the server's to send
void (() => client.track("checkout.started", {}))
// @ts-expect-error -- the property has the wrong type
void (() => client.track("order.created", { is_first: "yes" }))

const test = createTestAnalytics({ catalog, source: "server", userId: "user-1" })
test.client.track("order.created", { is_first: true })
const outcome: Promise<RelayOutcome> = relayWebEvent({
  catalog, adapter, body: null, userId: null, consent: "granted",
})
void outcome.then((value) => {
  if (value !== "malformed" || test.events().length !== 1) throw new Error("wrong result")
  console.log("ok")
})
`

const WEB = `
import { createAnalyticsClient, defineCatalog, event, p } from "@lyrolab/analytics"
import { createOpenPanelWebAdapter } from "@lyrolab/analytics/openpanel/web"
${CATALOG}
export const analytics = createAnalyticsClient({
  catalog,
  source: "web",
  adapter: createOpenPanelWebAdapter({ getAuthHeaders: async () => ({ authorization: "x" }) }),
})
analytics.track("checkout.started", {})
`

/** `types: []` and library checks on: the declarations must stand without Node or DOM types. */
const tsconfig = ({ globals = true, ...options }) =>
  JSON.stringify({
    compilerOptions: {
      target: "ES2022",
      lib: ["ES2022"],
      types: [],
      strict: true,
      skipLibCheck: false,
      ...options,
    },
    files: globals ? ["index.ts", "globals.d.ts"] : ["index.ts"],
  })

const GLOBALS = "declare const console: { log(line: string): void }\n"

const consumers = [
  {
    name: "ES module server",
    type: "module",
    source: SERVER,
    options: { module: "NodeNext" },
  },
  {
    name: "CommonJS server",
    type: "commonjs",
    source: SERVER,
    options: { module: "Node16" },
  },
  {
    name: "CommonJS server with the older module resolution",
    type: "commonjs",
    source: SERVER,
    options: {
      module: "CommonJS",
      moduleResolution: "Node10",
      ignoreDeprecations: "6.0",
    },
  },
  {
    name: "bundled web app",
    type: "module",
    source: WEB,
    options: {
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ES2022", "DOM"],
      globals: false,
      noEmit: true,
    },
    check: checkBundle,
  },
]

async function checkBundle(directory) {
  const outfile = join(directory, "bundle.js")
  await build({
    entryPoints: [join(directory, "index.ts")],
    bundle: true,
    platform: "browser",
    minify: true,
    outfile,
    logLevel: "silent",
  })
  const bundle = await readFile(outfile, "utf8")
  assert.match(bundle, /api\/analytics/)
  assert.doesNotMatch(bundle, /client-secret|__geo|account_mismatch/)
  console.log(`  bundle: ${bundle.length} bytes, no server code`)

  // A web build that imports the server entry point by mistake must fail.
  const mistake = join(directory, "mistake.js")
  await writeFile(
    mistake,
    `import { relayWebEvent } from "@lyrolab/analytics/openpanel/server"
    console.log(relayWebEvent)`,
  )
  const builds = [
    build({
      entryPoints: [mistake],
      bundle: true,
      platform: "browser",
      write: false,
      logLevel: "silent",
    }),
    viteBuild({
      root: directory,
      configFile: false,
      logLevel: "silent",
      build: { write: false, rollupOptions: { input: mistake } },
    }),
  ]
  await Promise.all(
    builds.map((mistaken) => assert.rejects(mistaken, /relayWebEvent/)),
  )
  console.log("  esbuild and Vite refuse the server entry point")
}

const checkConsumer = async (workspace, tarball, consumer, index) => {
  const directory = join(workspace, `consumer-${index}`)
  await mkdir(directory)
  await Promise.all([
    writeFile(
      join(directory, "package.json"),
      JSON.stringify({ private: true, type: consumer.type }),
    ),
    writeFile(join(directory, "tsconfig.json"), tsconfig(consumer.options)),
    writeFile(join(directory, "globals.d.ts"), GLOBALS),
    writeFile(join(directory, "index.ts"), consumer.source),
  ])
  await run("npm", ["install", "--no-audit", "--no-fund", tarball], {
    cwd: directory,
  })
  await run(process.execPath, [tsc, "-p", "."], { cwd: directory })
  if (consumer.check) await consumer.check(directory)
  else {
    const { stdout } = await run(process.execPath, ["index.js"], {
      cwd: directory,
    })
    assert.equal(stdout, "ok\n")
  }
  console.log(`ok: ${consumer.name}`)
}

const workspace = await mkdtemp(join(tmpdir(), "analytics-package-"))
try {
  const { stdout } = await run(
    "npm",
    ["pack", "--json", "--pack-destination", workspace],
    { cwd: root },
  )
  const [packed] = Object.values(
    JSON.parse(stdout.slice(stdout.search(/[[{]/))),
  )
  const files = packed.files.map((file) => file.path)
  assert.ok(files.every((path) => /^(dist\/|README|package\.json)/.test(path)))
  assert.ok(!files.some((path) => path.includes(".test.")))
  const tarball = join(workspace, packed.filename)
  await Promise.all(
    consumers.map((consumer, index) =>
      checkConsumer(workspace, tarball, consumer, index),
    ),
  )
} catch (error) {
  console.error(error.stdout || error)
  process.exitCode = 1
} finally {
  await rm(workspace, { recursive: true, force: true })
}
