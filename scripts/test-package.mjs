// Packs the library, installs the tarball in throwaway projects and checks that its types and its
// imports work in each: an ES module server, two CommonJS servers and a bundled web app.
// Also prints what each entry point adds to a web app.
import { build } from "esbuild"
import assert from "node:assert/strict"
import { execFile } from "node:child_process"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import { gzipSync } from "node:zlib"

const run = promisify(execFile)
const root = dirname(dirname(fileURLToPath(import.meta.url)))
const tsc = createRequire(import.meta.url).resolve("typescript/bin/tsc")
const manifest = JSON.parse(await readFile(join(root, "package.json"), "utf8"))

/** The versions this repository is tested with. */
const versionsOf = (...names) =>
  names.map((name) => `${name}@${manifest.devDependencies[name]}`)

const SERVER = `
import {
  type Analytics, createAnalytics, createTestProvider, defineEvent, type Message, type Provider,
} from "@lyrolab/analytics"
import { AnalyticsModule, AnalyticsService } from "@lyrolab/analytics/nestjs"
import { openPanel, openPanelRelay } from "@lyrolab/analytics/openpanel"

const orderPaid = defineEvent<{ order_id: string }>("order_paid")
const provider: Provider = openPanel({ clientId: "client", clientSecret: "secret" })
const relay = openPanelRelay({ apiUrl: "https://openpanel.example" })
const analyticsModule = AnalyticsModule.forRoot({
  provider,
  context: (request: { user?: { id: string } }) => ({ userId: request.user?.id }),
})
// @ts-expect-error -- the property has the wrong type
void (() => orderPaid({ order_id: 1 }))

const test = createTestProvider()
const analytics: Analytics = new AnalyticsService({ provider: test })
analytics.track(orderPaid({ order_id: "o1" }), { userId: "u1", revenue: 4990 })
void createAnalytics({ provider: test }).flush().then(() => {
  const [message]: Message[] = test.messages
  if (message?.userId !== "u1" || analyticsModule.global !== true || typeof relay !== "function")
    throw new Error("wrong result")
  console.log("ok")
})
`

const WEB = `
import { createRootRoute, Outlet } from "@tanstack/react-router"
import { defineEvent } from "@lyrolab/analytics"
import { openPanel } from "@lyrolab/analytics/openpanel"
import {
  AnalyticsProvider, Identify, trackClick, usePageView, useTrack, useTrackView, useTrackVisible,
} from "@lyrolab/analytics/react"
import { PageViews } from "@lyrolab/analytics/tanstack-router"

const added = defineEvent<{ id: string }>("added")
const provider = openPanel({ clientId: "client" })

function Page() {
  const track = useTrack()
  const ref = useTrackVisible(added({ id: "1" }))
  useTrackView(null)
  usePageView(null)
  return <button ref={ref} {...trackClick(added({ id: "1" }))} onFocus={() => track(added({ id: "2" }))} />
}

export const Route = createRootRoute({
  component: () => (
    <AnalyticsProvider provider={provider} consent="granted">
      <Identify user={{ id: "u1" }} groups={[{ id: "g1" }]} />
      <PageViews />
      <Page />
      <Outlet />
    </AnalyticsProvider>
  ),
})
// @ts-expect-error -- every app states its choice about consent
void (() => <AnalyticsProvider provider={provider} />)
`

const nest = versionsOf(
  "@nestjs/common",
  "@types/node",
  "reflect-metadata",
  "rxjs",
)

const consumers = [
  {
    name: "ES module server",
    type: "module",
    source: SERVER,
    dependencies: nest,
    options: { module: "NodeNext", types: ["node"] },
  },
  {
    name: "CommonJS server",
    type: "commonjs",
    source: SERVER,
    dependencies: nest,
    options: { module: "Node16", types: ["node"] },
  },
  {
    name: "CommonJS server with the older module resolution",
    type: "commonjs",
    source: SERVER,
    dependencies: nest,
    options: {
      module: "CommonJS",
      moduleResolution: "Node10",
      ignoreDeprecations: "6.0",
      types: ["node"],
    },
  },
  {
    name: "bundled web app",
    type: "module",
    source: WEB,
    dependencies: versionsOf(
      "@tanstack/react-router",
      "@types/react",
      "react",
      "react-dom",
    ),
    options: {
      module: "ESNext",
      moduleResolution: "Bundler",
      lib: ["ES2022", "DOM", "DOM.Iterable"],
      jsx: "react-jsx",
      noEmit: true,
    },
    check: checkBundles,
  },
]

const FRAMEWORKS = ["react", "react/jsx-runtime", "@tanstack/react-router"]

const bundle = async (directory, contents) => {
  const { outputFiles } = await build({
    stdin: { contents, resolveDir: directory, loader: "tsx" },
    bundle: true,
    platform: "browser",
    format: "esm",
    minify: true,
    write: false,
    external: FRAMEWORKS,
    logLevel: "silent",
  })
  return outputFiles[0].text
}

async function checkBundles(directory) {
  const app = await bundle(directory, WEB)
  // Neither the relay nor the entry points an app does not import.
  assert.doesNotMatch(app, /openpanel-client-ip|AsyncLocalStorage|expo-router/)

  const entries = ["", "/react", "/tanstack-router", "/openpanel"]
  const sizes = await Promise.all(
    entries.map((entry) =>
      bundle(directory, `export * from "@lyrolab/analytics${entry}"`),
    ),
  )
  const print = (name, code) =>
    console.log(
      `  ${name}: ${code.length} bytes, ${gzipSync(code).length} gzipped`,
    )
  entries.forEach((entry, index) =>
    print(`@lyrolab/analytics${entry}`, sizes[index]),
  )
  print("all that a web app uses", app)
}

const checkConsumer = async (workspace, tarball, consumer, index) => {
  const directory = join(workspace, `consumer-${index}`)
  const file = consumer.source === WEB ? "index.tsx" : "index.ts"
  await mkdir(directory)
  await Promise.all([
    writeFile(
      join(directory, "package.json"),
      JSON.stringify({ private: true, type: consumer.type }),
    ),
    writeFile(
      join(directory, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          target: "ES2022",
          lib: ["ES2022"],
          types: [],
          strict: true,
          skipLibCheck: true,
          ...consumer.options,
        },
        files: [file],
      }),
    ),
    writeFile(join(directory, file), consumer.source),
  ])
  await run(
    "npm",
    ["install", "--no-audit", "--no-fund", tarball, ...consumer.dependencies],
    { cwd: directory },
  )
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
