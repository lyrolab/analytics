// The part of Expo Router used here. Installing it would bring React Native along.
declare module "expo-router" {
  export function usePathname(): string
  export function useSegments(): string[]
}
