import { defineConfig, configDefaults } from "vitest/config";
import { playwright } from "@vitest/browser-playwright";
import type { BrowserCommand } from "vitest/node";
import path from "path";
import fs from "fs";
import { transformSync } from "@babel/core";
import { normalizePath } from "vite";

const appNodeModules = path.resolve(__dirname, "node_modules");
const rootNodeModules = path.resolve(__dirname, "../../node_modules");
const assistantImageHookPath = normalizePath(
  path.resolve(__dirname, "src/assistant-image/use-assistant-image.ts"),
);
const resolvePackageEntry = (packageName: string) => {
  const appPackagePath = path.resolve(appNodeModules, packageName);
  return fs.existsSync(appPackagePath)
    ? appPackagePath
    : path.resolve(rootNodeModules, packageName);
};

const dragPointerWithinElement: BrowserCommand<
  [selector: string, deltaX: number, deltaY: number, interrupt?: "blur" | "focus"]
> = async ({ provider, page, iframe }, selector, deltaX, deltaY, interrupt) => {
  if (provider.name !== "playwright") {
    throw new Error(`dragPointerWithinElement requires Playwright, received ${provider.name}`);
  }
  const box = await iframe.locator(selector).boundingBox();
  if (!box) {
    throw new Error(`Cannot drag hidden browser-test element: ${selector}`);
  }
  const startX = box.x + box.width * 0.75;
  const startY = box.y + box.height / 2;
  await page.mouse.move(startX, startY);
  await page.mouse.down();
  await page.mouse.move(startX + deltaX, startY + deltaY, { steps: 3 });
  if (interrupt) {
    await iframe.locator("body").evaluate((body, type) => {
      body.ownerDocument.defaultView!.dispatchEvent(new Event(type));
    }, interrupt);
    // Keep moving without pointerup: an interrupted drag must no longer resize.
    await page.mouse.move(startX + deltaX * 2, startY + deltaY * 2, { steps: 3 });
  }
  await page.mouse.up();
};

export default defineConfig({
  plugins: [
    {
      name: "assistant-image-production-compiler",
      enforce: "pre",
      transform(code, id) {
        if (id !== assistantImageHookPath) return;
        // Exercise the shipped compiler path, not only Vite's TypeScript transform.
        const caller = {
          name: "metro",
          bundler: "metro",
          platform: "web",
          isDev: false,
          supportsReactCompiler: true,
          supportsStaticESM: true,
        };
        const result = transformSync(code, {
          filename: id,
          cwd: __dirname,
          configFile: path.resolve(__dirname, "babel.config.js"),
          babelrc: false,
          envName: "production",
          compact: false,
          sourceMaps: true,
          caller,
        });
        if (!result?.code) throw new Error("Assistant image production compilation failed");
        return { code: result.code, map: result.map };
      },
    },
  ],
  test: {
    environment: "node",
    exclude: [...configDefaults.exclude, "e2e/**"],
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          environment: "node",
          include: ["src/**/*.{test,spec}.{ts,tsx}", "native-release-version.test.ts"],
          setupFiles: [path.resolve(__dirname, "vitest.setup.ts")],
          exclude: [...configDefaults.exclude, "e2e/**", "src/**/*.browser.{test,spec}.{ts,tsx}"],
        },
      },
      {
        extends: true,
        test: {
          name: "browser",
          fileParallelism: false,
          include: ["src/**/*.browser.{test,spec}.{ts,tsx}"],
          browser: {
            enabled: true,
            provider: playwright(),
            headless: true,
            connectTimeout: 180_000,
            instances: [{ browser: "chromium" }],
            screenshotDirectory: ".vitest-screenshots",
            commands: { dragPointerWithinElement },
          },
          globalSetup: path.resolve(__dirname, "src/runtime/websocket-test-global-setup.ts"),
        },
      },
    ],
    /**
     * Expo pulls in native tooling (xcode, etc.) that executes files relying on `process.send`.
     * Vitest's default worker pool uses worker_threads, which intentionally stub that API and
     * immediately throw `Unexpected call to process.send`. Running the suite in forked processes
     * keeps `process.send` intact so the app tests can boot before hitting the intentional failures.
     */
    pool: "forks",
    maxWorkers: 2,
    server: {
      deps: {
        fallbackCJS: true,
        inline: ["zustand", "@tanstack/react-query", "react-native-web"],
      },
    },
  },
  // Reanimated and Expo Image ship native and web versions of their dependencies.
  // Vite's dependency optimizer does not apply resolve.extensions, so scanning
  // picks native modules that react-native-web cannot load. Leave them unbundled
  // so the resolver selects the .web entries. Expo's clipboard entry also contains
  // JSX and pulls native core modules into the scan; browser tests mock that boundary.
  optimizeDeps: {
    include: [
      "react/jsx-runtime",
      "react/compiler-runtime",
      "@react-native/normalize-colors",
      "@tanstack/react-query",
      "@dnd-kit/core",
      "@dnd-kit/sortable",
      "@dnd-kit/utilities",
      "hoist-non-react-statics",
      "htmlparser2",
      "invariant",
      "fbjs/lib/invariant",
      "react-native-markdown-display",
    ],
    exclude: [
      // Real component subpaths must share the React alias with the renderer.
      "react-native-unistyles",
      "react-native-reanimated",
      // Resolve web entrypoints before scanning the gesture handler's native imports.
      "react-native-gesture-handler",
      "@react-native-masked-view/masked-view",
      "expo-image",
      "expo-clipboard",
      "expo-modules-core",
      "expo-router",
    ],
  },
  // The globals a React Native bundler defines, which esbuild is no longer there to supply for
  // the package excluded above.
  define: {
    "process.env.JEST_WORKER_ID": "undefined",
    __DEV__: "false",
    global: "globalThis",
  },
  resolve: {
    extensions: [
      ".web.mjs",
      ".web.js",
      ".web.mts",
      ".web.ts",
      ".web.jsx",
      ".web.tsx",
      ".mjs",
      ".js",
      ".mts",
      ".ts",
      ".jsx",
      ".tsx",
      ".json",
    ],
    alias: [
      { find: "@", replacement: path.resolve(__dirname, "src") },
      // Must precede the `react-native` alias: a string `find` matches by prefix, so these
      // subpaths would otherwise resolve inside a react-native-web *file* and break dependency
      // scanning. Expo maps its image resolver to the web implementation; Reanimated imports
      // the Fabric shim only on the native path, which no test takes.
      {
        find: /^react-native\/Libraries\/Image\/resolveAssetSource$/,
        replacement: path.resolve(rootNodeModules, "expo-asset/build/resolveAssetSource.js"),
      },
      {
        find: /^react-native\/Libraries\/Renderer\/shims\/ReactFabric$/,
        replacement: path.resolve(__dirname, "test-stubs/react-native-fabric-shim.ts"),
      },
      // Point to the ESM build so Vite can transform its imports and apply the
      // react alias below (the CJS build uses require('react') which bypasses
      // Vite alias resolution).
      {
        find: "react-native",
        replacement: path.resolve(rootNodeModules, "react-native-web/dist/index.js"),
      },
      { find: "react", replacement: resolvePackageEntry("react") },
      {
        find: "react-dom",
        replacement: resolvePackageEntry("react-dom"),
      },
      {
        find: /^@xterm\/addon-ligatures\/lib\/addon-ligatures\.mjs$/,
        replacement: path.resolve(__dirname, "test-stubs/xterm-addon-ligatures.ts"),
      },
      {
        find: /^@xterm\/addon-ligatures$/,
        replacement: path.resolve(__dirname, "test-stubs/xterm-addon-ligatures.ts"),
      },
      {
        find: /^react-native-unistyles$/,
        replacement: path.resolve(__dirname, "test-stubs/react-native-unistyles.ts"),
      },
      {
        find: /^react-native-svg$/,
        replacement: path.resolve(__dirname, "test-stubs/react-native-svg.ts"),
      },
      // Both ship untranspiled Flow and fail to parse on import, which takes out any test that
      // mounts a menu surface.
      {
        find: /^react-native-safe-area-context$/,
        replacement: path.resolve(__dirname, "test-stubs/react-native-safe-area-context.ts"),
      },
      {
        find: /^@gorhom\/bottom-sheet$/,
        replacement: path.resolve(__dirname, "test-stubs/gorhom-bottom-sheet.ts"),
      },
      {
        find: /^react-native-reanimated\/scripts\/validate-worklets-version$/,
        replacement: path.resolve(__dirname, "test-stubs/reanimated-validate-worklets-version.ts"),
      },
      {
        find: /^expo-linking$/,
        replacement: path.resolve(__dirname, "test-stubs/expo-linking.ts"),
      },
      {
        find: /^lucide-react-native$/,
        replacement: path.resolve(__dirname, "test-stubs/lucide-react-native.ts"),
      },
    ],
  },
});
