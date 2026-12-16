// `plautus/native`: render generated SwiftUI at 2x without a window or a
// simulator, a batch of rows in one process, and hold a view's web twin
// to the render. Apart from the root, since only a suite with native
// views needs it and the rest shouldn't load it.

export type {
  NativeBatchOptions,
  NativeManifestRow,
  NativeRenderOptions,
  NativeRenderResult,
  NativeRgb,
  NativeRow,
  NativeSize,
  NativeSources,
  NativeTheme,
  NativeViewName,
} from "./native-render.ts";
export {
  ensureNativeRenderer,
  NATIVE_SCALE,
  NATIVE_THEMES,
  NATIVE_VIEW_NAMES,
  nativeManifest,
  nativeRendererAvailable,
  nativeRows,
  renderNativeRow,
  renderNativeRows,
} from "./native-render.ts";
export type {
  NativeTwinLocator,
  NativeWebOptions,
  NativeWebPage,
  NativeWebReport,
} from "./native-web.ts";
export { compareNativeWeb } from "./native-web.ts";
import { nativeWebMatchers } from "./native-web.ts";
/** `toMatchNative`, for `expect.extend(nativeMatchers)`. */
export const nativeMatchers: typeof nativeWebMatchers = nativeWebMatchers;
