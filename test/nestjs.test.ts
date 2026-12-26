import "reflect-metadata"
import {
  Controller,
  type ExecutionContext,
  Get,
  HttpException,
  Inject,
  type INestApplication,
  Injectable,
  Module,
  Param,
  UseGuards,
} from "@nestjs/common"
import { NestFactory } from "@nestjs/core"
import { afterEach, beforeEach, expect, it, vi } from "vitest"
import {
  createTestProvider,
  defineEvent,
  type Message,
  type TestProvider,
} from "../src/index.js"
import {
  AnalyticsModule,
  type AnalyticsModuleOptions,
  AnalyticsService,
} from "../src/nestjs/index.js"

const shipped = defineEvent<{ id: string }>("shipped")
const refused = defineEvent("refused")

interface AppRequest {
  headers: Record<string, string | undefined>
  user?: { id: string; organization: string }
}

// Decorators are applied as functions: the compiler of the tests does not write their metadata.
class Orders {
  constructor(private readonly analytics: AnalyticsService) {}
  async ship(id: string, options?: { userId: string | null }) {
    await new Promise((resolve) => setTimeout(resolve, 2))
    this.analytics.track(shipped({ id }), options)
  }
}
Injectable()(Orders)
Inject(AnalyticsService)(Orders, undefined, 0)

class Guard {
  constructor(private readonly analytics: AnalyticsService) {}
  canActivate(context: ExecutionContext) {
    const request = context.switchToHttp().getRequest<AppRequest>()
    const { user } = request.headers
    if (user) request.user = { id: user, organization: "acme" }
    if (user !== "banned") return true
    this.analytics.track(refused())
    throw new HttpException("banned", 403)
  }
}
Injectable()(Guard)
Inject(AnalyticsService)(Guard, undefined, 0)

class OrdersController {
  constructor(private readonly orders: Orders) {}
  async ship(id: string) {
    await this.orders.ship(id)
    return id
  }
  async shipFor(id: string) {
    await this.orders.ship(id, { userId: "customer" })
    await this.orders.ship(id, { userId: null })
  }
}
const decorate = (method: "ship" | "shipFor", path: string) => {
  Get(path)(
    OrdersController.prototype,
    method,
    Object.getOwnPropertyDescriptor(OrdersController.prototype, method)!,
  )
  Param("id")(OrdersController.prototype, method, 0)
}
decorate("ship", ":id")
decorate("shipFor", ":id/for")
UseGuards(Guard)(OrdersController)
Controller("orders")(OrdersController)
Inject(Orders)(OrdersController, undefined, 0)

let app: INestApplication
let analytics: TestProvider

const start = async (options: Partial<AnalyticsModuleOptions> = {}) => {
  class AppModule {}
  Module({
    imports: [
      AnalyticsModule.forRootAsync({
        useFactory: async () => ({
          provider: analytics,
          context: ({ user }: AppRequest) => ({
            userId: user?.id,
            groupIds: user && [user.organization],
          }),
          ...options,
        }),
      }),
    ],
    providers: [Orders],
    controllers: [OrdersController],
  })(AppModule)
  app = await NestFactory.create(AppModule, { logger: false })
  app.setGlobalPrefix("api")
  await app.listen(0, "127.0.0.1")
}

const get = async (path: string, user?: string) => {
  const response = await fetch(`${await app.getUrl()}/api/${path}`, {
    headers: user ? { user } : {},
  })
  return response.status
}

const summary = () =>
  analytics.messages.map(
    (message) =>
      `${message.type === "track" ? message.event.name : message.type} by ${message.userId} in [${message.groupIds.join()}]`,
  )

beforeEach(() => {
  analytics = createTestProvider()
})
afterEach(() => app.close())

it("reports each event under the user of its own request", async () => {
  await start()
  const statuses = await Promise.all([
    get("orders/1", "u1"),
    get("orders/2", "u2"),
    get("orders/3"),
  ])
  expect(statuses).toEqual([200, 200, 200])
  expect(summary().sort()).toEqual([
    "shipped by null in []",
    "shipped by u1 in [acme]",
    "shipped by u2 in [acme]",
  ])
})

it("knows the user in a guard that refuses the request", async () => {
  await start()
  expect(await get("orders/1", "banned")).toBe(403)
  expect(summary()).toEqual(["refused by banned in [acme]"])
})

it("lets an event say who it is about, nobody included", async () => {
  await start()
  await get("orders/1/for", "u1")
  expect(summary()).toEqual([
    "shipped by customer in []",
    "shipped by null in []",
  ])
})

it("reports without a user outside of requests", async () => {
  await start()
  await app.get(Orders).ship("1")
  expect(summary()).toEqual(["shipped by null in []"])
})

it("answers the request even if its context cannot be read", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {})
  await start({
    context() {
      throw new Error("a bug in the app")
    },
  })
  expect(await get("orders/1")).toBe(200)
  expect(summary()).toEqual(["shipped by null in []"])
  expect(error).toHaveBeenCalledOnce()
  error.mockRestore()
})

it("stops within five seconds when the provider does not answer", async () => {
  await start({ provider: { send: () => new Promise(() => {}) } })
  await app.get(Orders).ship("1")
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] })
  const closed = app.close()
  // Nest reaches its shutdown hooks a few turns of the event loop later.
  await vi.waitFor(() => expect(vi.getTimerCount()).toBe(1))
  await vi.advanceTimersByTimeAsync(5_000)
  await closed
  vi.useRealTimers()
})

it("sends the last events before the app stops", async () => {
  const sent: Message[] = []
  await start({
    provider: {
      async send(message) {
        await new Promise((resolve) => setTimeout(resolve, 20))
        sent.push(message)
      },
    },
  })
  await app.get(Orders).ship("1")
  await app.close()
  expect(sent).toHaveLength(1)
})
