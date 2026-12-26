import {
  type DynamicModule,
  type FactoryProvider,
  type MiddlewareConsumer,
  Module,
  type ModuleMetadata,
  type NestModule,
} from "@nestjs/common"
import {
  type AnalyticsModuleOptions,
  AnalyticsService,
  currentRequest,
} from "./analytics.service.js"

export type { AnalyticsModuleOptions }

export interface AnalyticsModuleAsyncOptions
  extends
    Pick<ModuleMetadata, "imports">,
    Pick<FactoryProvider<AnalyticsModuleOptions>, "useFactory" | "inject"> {}

/** Global: import it once in the root module. Sends what is left when the app shuts down. */
export class AnalyticsModule implements NestModule {
  static forRoot(options: AnalyticsModuleOptions): DynamicModule {
    return AnalyticsModule.forRootAsync({ useFactory: () => options })
  }

  static forRootAsync({
    imports = [],
    inject = [],
    useFactory: createOptions,
  }: AnalyticsModuleAsyncOptions): DynamicModule {
    return {
      module: AnalyticsModule,
      global: true,
      imports,
      providers: [
        {
          provide: AnalyticsService,
          inject,
          useFactory: async (...dependencies: unknown[]) =>
            new AnalyticsService(await createOptions(...dependencies)),
        },
      ],
      exports: [AnalyticsService],
    }
  }

  // A middleware, unlike an interceptor, also covers guards and exception filters.
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply((request: unknown, _response: unknown, next: () => void) => {
        currentRequest.run(request, next)
      })
      .forRoutes("{*path}")
  }
}

Module({})(AnalyticsModule)
