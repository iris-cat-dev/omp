import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ComponentType,
  type CSSProperties,
} from "react";
import { useIsFocused } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { Platform, Pressable, Text, View, type ViewStyle } from "react-native";
import { StyleSheet, useUnistyles } from "react-native-unistyles";
import { useRouter } from "expo-router";
import { ArrowRight, Boxes, FolderOpen, Inbox, Sparkles } from "lucide-react-native";
import { OmpIcon } from "@/components/icons/omp-icon";
import { MenuHeader } from "@/components/headers/menu-header";
import { RetainedPanelActivity, useRetainedPanelActive } from "@/components/retained-panel";
import { Switch } from "@/components/ui/switch";
import { useOpenAddProject } from "@/hooks/use-open-add-project";
import { useAppSettings } from "@/hooks/use-settings";
import { useAppActivelyVisible } from "@/hooks/use-app-visible";
import { usePluginBackgroundState } from "@/plugins/background";
import { usePanelStore } from "@/stores/panel-store";
import {
  useIsCompactFormFactor,
  HEADER_INNER_HEIGHT,
  HEADER_INNER_HEIGHT_MOBILE,
  HEADER_TOP_PADDING_MOBILE,
} from "@/constants/layout";
import { TitlebarDragRegion } from "@/components/desktop/titlebar-drag-region";
import { useLocalDaemonServerId } from "@/hooks/use-is-local-daemon";
import {
  buildHostAgentDetailRoute,
  buildSettingsAddHostRoute,
  buildSettingsHostSectionRoute,
} from "@/utils/host-routes";
import { ImportSessionSheet } from "@/components/import-session-sheet";
import { useHostRuntimeClient, useHosts } from "@/runtime/host-runtime";
import { useOpenProject } from "@/hooks/use-open-project";
import type { Href } from "expo-router";
import { ompBrandColors } from "@/styles/theme";
import { inlineUnistylesStyle } from "@/styles/unistyles-inline-style";
import { resolveActiveHostServerId } from "@/types/host-connection";

const HOME_PALETTE = {
  canvas: "#08090c",
  panel: "#101218",
  panelHover: "#171b25",
  border: "#2a2e3d",
  borderHover: "#48516b",
  text: "#f5f6f8",
  secondary: "#b3b8c3",
  muted: "#9097a6",
} as const;

// Each pair follows the highlight and body colors produced by the corresponding GPU hue.
const TERN_COLORWAY = { hue: 329, colors: ["#34e4c9", "#8f9bff"] } as const;
const ORIGINAL_OMP_COLORWAY = {
  hue: 41,
  colors: [ompBrandColors.cyan, ompBrandColors.magenta],
} as const;
const HOME_EASTER_EGG_COLORWAYS = [
  { hue: 5, colors: ["#65caff", "#cf9aff"] }, // Sky / orchid
  { hue: 77, colors: ["#dd9aff", "#ff8b9b"] }, // Orchid / coral
  { hue: 113, colors: ["#ff91df", "#f4a477"] }, // Pink / apricot
  { hue: 149, colors: ["#ff93a6", "#d6c466"] }, // Rose / gold
  { hue: 185, colors: ["#ffa467", "#99cc63"] }, // Tangerine / spring green
  { hue: 221, colors: ["#ebca65", "#67ce89"] }, // Gold / jade
  { hue: 257, colors: ["#a6da53", "#56d2bb"] }, // Lime / mint
  { hue: 293, colors: ["#5be38a", "#72bfff"] }, // Emerald / sky
] as const;

function chooseHomeColorway() {
  const roll = Math.random();
  if (roll < 0.6) return TERN_COLORWAY;
  if (roll < 0.9) return ORIGINAL_OMP_COLORWAY;
  return HOME_EASTER_EGG_COLORWAYS[Math.floor(Math.random() * HOME_EASTER_EGG_COLORWAYS.length)];
}

// Choose once per application window, not on route remounts or animation changes.
const { hue: HOME_POSTER_HUE, colors: HOME_MARK_GRADIENT } = chooseHomeColorway();
const [homePrimary, homeSecondary] = HOME_MARK_GRADIENT;

const TILE_ACCENTS = {
  primary: { color: homePrimary, border: `${homePrimary}52`, glow: `${homePrimary}24` },
  secondary: { color: homeSecondary, border: `${homeSecondary}52`, glow: `${homeSecondary}24` },
};

type TileAccent = keyof typeof TILE_ACCENTS;

const LIGHT_TILE_HOVER_SHADOW = "0 12px 32px rgba(20, 20, 20, 0.08)";

const webBrandMarkStyle =
  Platform.OS === "web"
    ? inlineUnistylesStyle({
        boxShadow: `0 0 42px ${homePrimary}17, 0 0 24px ${homeSecondary}14`,
      })
    : null;

const POSTER_PIXEL_BUDGET = 2_200_000;
const POSTER_LOADER_ID = "omp-poster-loader";
const POSTER_LOADER_SRC = "/omp-poster-loader.js";

interface PosterStencil {
  free: () => void;
  render: (elapsedMs: number) => void;
  resize: (width: number, height: number) => void;
}

interface PosterRenderer {
  pause(): void;
  resume(): void;
  dispose(): void;
}

interface PosterModule {
  init: () => Promise<unknown>;
  createStencil: (
    canvas: HTMLCanvasElement,
    hue?: number,
  ) => PosterStencil | Promise<PosterStencil>;
}

declare global {
  interface Window {
    __OMP_POSTER_MODULE__?: PosterModule;
  }
}

let posterModulePromise: Promise<PosterModule> | null = null;

function loadPosterModule(): Promise<PosterModule> {
  if (window.__OMP_POSTER_MODULE__) {
    return Promise.resolve(window.__OMP_POSTER_MODULE__);
  }
  if (posterModulePromise) return posterModulePromise;

  const loadPromise = new Promise<PosterModule>((resolve, reject) => {
    document.getElementById(POSTER_LOADER_ID)?.remove();

    const script = document.createElement("script");
    script.id = POSTER_LOADER_ID;
    script.type = "module";
    script.src = POSTER_LOADER_SRC;
    script.addEventListener(
      "load",
      () => {
        const posterModule = window.__OMP_POSTER_MODULE__;
        if (posterModule) {
          resolve(posterModule);
          return;
        }
        script.remove();
        reject(new Error("OMP poster module loaded without exposing its API"));
      },
      { once: true },
    );
    script.addEventListener(
      "error",
      () => {
        script.remove();
        reject(new Error(`Failed to load ${POSTER_LOADER_SRC}`));
      },
      { once: true },
    );
    document.head.append(script);
  });

  posterModulePromise = loadPromise.catch((error: unknown) => {
    posterModulePromise = null;
    throw error;
  });
  return posterModulePromise;
}

const webHomeCanvasStyle =
  Platform.OS === "web"
    ? inlineUnistylesStyle<ViewStyle & Pick<CSSProperties, "backgroundImage">>({
        backgroundImage: `radial-gradient(ellipse at 0% 100%, ${homeSecondary}29, transparent 62%), radial-gradient(ellipse at 0% 65%, ${homePrimary}12, transparent 54%)`,
      })
    : null;

function createPosterRenderer(host: HTMLDivElement): PosterRenderer {
  const canvas = document.createElement("canvas");
  canvas.setAttribute("aria-hidden", "true");
  Object.assign(canvas.style, {
    position: "absolute",
    inset: "0",
    width: "100%",
    height: "100%",
    imageRendering: "pixelated",
  });
  host.append(canvas);

  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  let stencil: PosterStencil | null = null;
  let animationFrame: number | null = null;
  let needsResize = true;
  let active = false;
  let initializing = false;
  let elapsedMs = 0;
  let startedAt: number | null = null;
  let disposed = false;

  const resolveRenderSize = () => {
    const bounds = host.getBoundingClientRect();
    const width = Math.max(320, bounds.width);
    const height = Math.max(240, bounds.height);
    const devicePixelRatio = Math.max(1, window.devicePixelRatio || 1);
    const budgetScale = Math.sqrt(POSTER_PIXEL_BUDGET / (width * height));
    const renderScale = Math.max(0.55, Math.min(devicePixelRatio, budgetScale));
    return {
      width: Math.round(width * renderScale),
      height: Math.round(height * renderScale),
    };
  };

  const initialize = async () => {
    const posterModule = await loadPosterModule();
    if (!active) return;
    await posterModule.init();
    if (!active) return;
    const nextStencil = await posterModule.createStencil(canvas, HOME_POSTER_HUE);
    if (disposed) {
      nextStencil.free();
    } else {
      stencil = nextStencil;
    }
  };

  // Initialization, resize and animation share one frame. A late GPU promise or
  // ResizeObserver notification must not restart a paused or disposed poster.
  function scheduleFrame() {
    if (!active || initializing || animationFrame !== null) return;
    if (!needsResize && reducedMotion.matches) return;
    animationFrame = window.requestAnimationFrame(renderFrame);
  }

  function renderFrame(timestamp: number) {
    animationFrame = null;
    if (!stencil) {
      initializing = true;
      void initialize().then(
        () => {
          initializing = false;
          return scheduleFrame();
        },
        (error: unknown) => {
          initializing = false;
          if (!disposed) console.error("Failed to initialize the OMP poster renderer", error);
        },
      );
      return;
    }
    if (needsResize) {
      const size = resolveRenderSize();
      stencil.resize(size.width, size.height);
      needsResize = false;
    }
    if (!reducedMotion.matches) {
      startedAt ??= timestamp - elapsedMs;
      elapsedMs = timestamp - startedAt;
    }
    stencil.render(elapsedMs);
    scheduleFrame();
  }

  const cancelFrame = () => {
    startedAt = null;
    if (animationFrame !== null) {
      window.cancelAnimationFrame(animationFrame);
      animationFrame = null;
    }
  };
  const handleMotionChange = () => {
    cancelFrame();
    scheduleFrame();
  };
  const resizeObserver = new ResizeObserver(() => {
    needsResize = true;
    scheduleFrame();
  });
  resizeObserver.observe(host);
  reducedMotion.addEventListener("change", handleMotionChange);

  return {
    resume() {
      active = true;
      scheduleFrame();
    },
    pause() {
      active = false;
      cancelFrame();
    },
    dispose() {
      disposed = true;
      resizeObserver.disconnect();
      reducedMotion.removeEventListener("change", handleMotionChange);
      stencil?.free();
      canvas.remove();
    },
  };
}

function HomePoster() {
  const hostRef = useRef<View>(null);
  const rendererRef = useRef<PosterRenderer | null>(null);
  const panelActive = useRetainedPanelActive();
  const appActive = useAppActivelyVisible();

  useLayoutEffect(() => {
    if (!panelActive || !appActive || !("gpu" in navigator)) return;
    const host = hostRef.current as unknown as HTMLDivElement;
    rendererRef.current ??= createPosterRenderer(host);
    const renderer = rendererRef.current;
    renderer.resume();
    window.addEventListener("pagehide", renderer.pause);
    window.addEventListener("pageshow", renderer.resume);
    return () => {
      renderer.pause();
      window.removeEventListener("pagehide", renderer.pause);
      window.removeEventListener("pageshow", renderer.resume);
    };
  }, [appActive, panelActive]);

  useLayoutEffect(() => {
    return () => {
      rendererRef.current?.dispose();
      rendererRef.current = null;
    };
  }, []);

  return <View ref={hostRef} style={styles.posterHost} testID="home-poster" />;
}

export function OpenProjectScreen() {
  const isFocused = useIsFocused();
  return (
    <RetainedPanelActivity active={isFocused}>
      <OpenProjectScreenContent />
    </RetainedPanelActivity>
  );
}

function OpenProjectScreenContent() {
  const { t } = useTranslation();
  const { theme } = useUnistyles();
  const router = useRouter();
  const openDesktopAgentList = usePanelStore((s) => s.openDesktopAgentList);
  const openProjectPicker = useOpenAddProject();
  const localServerId = useLocalDaemonServerId();
  const hosts = useHosts();
  const [importServerId, setImportServerId] = useState<string | null>(null);
  const importClient = useHostRuntimeClient(importServerId ?? "");
  const openImportedProject = useOpenProject(importServerId);
  const [isImportSheetOpen, setIsImportSheetOpen] = useState(false);
  const {
    settings: { homeAnimationsEnabled: storedHomeAnimationsEnabled },
    isLoading: areSettingsLoading,
    updateSettings,
  } = useAppSettings();
  const background = usePluginBackgroundState();
  const showHomeEffects =
    !areSettingsLoading && background.status !== "loading" && background.status !== "ready";
  const homeAnimationsEnabled = showHomeEffects && storedHomeAnimationsEnabled;
  const isLight = theme.colorScheme === "light";

  const isCompactLayout = useIsCompactFormFactor();

  useEffect(() => {
    if (!isCompactLayout) {
      openDesktopAgentList();
    }
  }, [isCompactLayout, openDesktopAgentList]);

  const handleOpenPicker = useCallback(() => {
    void openProjectPicker();
  }, [openProjectPicker]);

  const handleOpenProviders = useCallback(() => {
    const serverId = resolveActiveHostServerId({
      selectedServerId: null,
      localServerId,
      hosts,
      orderedHosts: hosts,
    });
    router.push(
      serverId
        ? buildSettingsHostSectionRoute(serverId, "providers")
        : buildSettingsAddHostRoute(Date.now()),
    );
  }, [hosts, localServerId, router]);

  const handleOpenImportSession = useCallback(() => {
    if (!localServerId) return;
    setImportServerId(localServerId);
    setIsImportSheetOpen(true);
  }, [localServerId]);
  const handleCloseImportSession = useCallback(() => setIsImportSheetOpen(false), []);
  const handleAnimationsChange = useCallback(
    (enabled: boolean) => {
      void updateSettings({ homeAnimationsEnabled: enabled });
    },
    [updateSettings],
  );

  const handleImported = useCallback(
    (agent: { id: string; cwd: string }) => {
      if (!importServerId) return;
      void (async () => {
        const result = await openImportedProject(agent.cwd);
        if (result.ok) {
          router.push(buildHostAgentDetailRoute(importServerId, agent.id) as Href);
        }
      })();
    },
    [importServerId, openImportedProject, router],
  );

  const showDarkCanvas = showHomeEffects && !isLight;

  return (
    <View
      style={[
        styles.container,
        showDarkCanvas && styles.canvasDark,
        showDarkCanvas && webHomeCanvasStyle,
      ]}
    >
      {Platform.OS === "web" && showDarkCanvas && homeAnimationsEnabled ? <HomePoster /> : null}
      <MenuHeader borderless />
      <View style={styles.content}>
        <TitlebarDragRegion />
        <View style={styles.brand}>
          <View style={[styles.brandMark, isLight ? styles.brandMarkLight : webBrandMarkStyle]}>
            <OmpIcon
              size={58}
              color={theme.colors.foreground}
              gradientColors={isLight ? undefined : HOME_MARK_GRADIENT}
            />
          </View>
          <View style={styles.brandCaption}>
            <Text style={styles.brandName}>OMP</Text>
            <View style={[styles.brandCaptionRule, isLight && styles.brandCaptionRuleLight]} />
            <Text style={styles.brandMeta}>DESKTOP</Text>
          </View>
        </View>
        {showHomeEffects ? (
          <View style={styles.motionPreference}>
            <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
              <Sparkles
                size={theme.iconSize.sm}
                color={isLight ? theme.colors.foregroundMuted : HOME_PALETTE.secondary}
              />
            </View>
            <Switch
              value={homeAnimationsEnabled}
              onValueChange={handleAnimationsChange}
              accessibilityLabel={t("openProject.motion.accessibilityLabel")}
              testID="home-animations-switch"
            />
          </View>
        ) : null}
        <View style={styles.tiles}>
          <HomeTile
            index="01"
            accent="primary"
            icon={Boxes}
            title={t("openProject.tiles.providers.title")}
            description={t("openProject.tiles.providers.description")}
            onPress={handleOpenProviders}
            testID="open-project-providers"
            animationsEnabled={homeAnimationsEnabled}
          />
          <HomeTile
            index="02"
            accent="secondary"
            icon={FolderOpen}
            title={t("openProject.tiles.addProject.title")}
            description={t("openProject.tiles.addProject.description")}
            onPress={handleOpenPicker}
            testID="open-project-submit"
            animationsEnabled={homeAnimationsEnabled}
          />
          <HomeTile
            index="03"
            accent="primary"
            icon={Inbox}
            title={t("openProject.tiles.importSession.title")}
            description={t("openProject.tiles.importSession.description")}
            onPress={handleOpenImportSession}
            testID="open-project-import-session"
            animationsEnabled={homeAnimationsEnabled}
          />
        </View>
      </View>
      <ImportSessionSheet
        visible={isImportSheetOpen}
        client={importClient}
        serverId={importServerId}
        onClose={handleCloseImportSession}
        onImported={handleImported}
      />
    </View>
  );
}

interface HomeTileProps {
  index: string;
  accent: TileAccent;
  icon: ComponentType<{ size: number; color: string }>;
  title: string;
  description: string;
  onPress: () => void;
  testID?: string;
  animationsEnabled: boolean;
}

function HomeTile({
  index,
  accent,
  icon: Icon,
  title,
  description,
  onPress,
  testID,
  animationsEnabled,
}: HomeTileProps) {
  // useUnistyles is acceptable here: leaf component, off the hot path (home screen renders once).
  const { theme } = useUnistyles();
  const [hovered, setHovered] = useState(false);
  const handleHoverIn = useCallback(() => setHovered(true), []);
  const handleHoverOut = useCallback(() => setHovered(false), []);
  const accentStyle = TILE_ACCENTS[accent];
  const isLight = theme.colorScheme === "light";
  const hoverColor = isLight ? theme.colors.foreground : accentStyle.color;
  const restingIconColor = isLight ? theme.colors.foregroundMuted : accentStyle.color;
  const restingArrowColor = isLight ? theme.colors.foregroundExtraMuted : HOME_PALETTE.muted;
  const hoverShadow = isLight ? LIGHT_TILE_HOVER_SHADOW : `0 18px 54px ${accentStyle.glow}`;

  const webTileStyle = useMemo(
    () =>
      Platform.OS === "web"
        ? inlineUnistylesStyle({
            boxShadow: hovered ? hoverShadow : "0 0 0 transparent",
            transition: animationsEnabled
              ? "transform 180ms cubic-bezier(0.2, 0.8, 0.2, 1), background-color 180ms ease, border-color 180ms ease, box-shadow 180ms ease"
              : "none",
          })
        : null,
    [animationsEnabled, hoverShadow, hovered],
  );

  const pressableStyle = useCallback(
    ({ pressed }: { pressed: boolean }) => [
      styles.tile,
      hovered && animationsEnabled && styles.tileHovered,
      pressed && styles.tilePressed,
      webTileStyle,
    ],
    [animationsEnabled, hovered, webTileStyle],
  );

  return (
    <Pressable
      accessibilityRole="button"
      onPress={onPress}
      onHoverIn={handleHoverIn}
      onHoverOut={handleHoverOut}
      testID={testID}
      style={pressableStyle}
    >
      {isLight ? null : (
        <View
          style={[
            styles.tileSignal,
            { backgroundColor: accentStyle.color, width: hovered && animationsEnabled ? 76 : 32 },
          ]}
        />
      )}
      <View style={styles.tileHeader}>
        <View style={[styles.iconFrame, !isLight && { borderColor: accentStyle.border }]}>
          <Icon size={22} color={hovered ? hoverColor : restingIconColor} />
        </View>
        <View style={styles.tileMeta}>
          <Text style={styles.tileIndex}>{index}</Text>
          <ArrowRight size={16} color={hovered ? hoverColor : restingArrowColor} />
        </View>
      </View>
      <View style={styles.tileText}>
        <Text style={styles.tileTitle}>{title}</Text>
        <Text style={styles.tileDescription}>{description}</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create((theme) => ({
  container: {
    flex: 1,
    backgroundColor: theme.colors.surface0,
    userSelect: "none",
  },
  canvasDark: {
    backgroundColor: HOME_PALETTE.canvas,
  },
  posterHost: {
    position: "absolute",
    inset: 0,
    overflow: "hidden",
    pointerEvents: "none",
    // Tern puts the bright arc in the lower left, away from the central content.
    transform: [{ rotate: "180deg" }],
  },
  content: {
    position: "relative",
    flex: 1,
    justifyContent: { xs: "flex-start", md: "center" },
    alignItems: "center",
    padding: theme.spacing[6],
    paddingTop: { xs: theme.spacing[8] + theme.spacing[2], md: theme.spacing[6] },
    overflow: "hidden",
    paddingBottom: {
      xs: HEADER_INNER_HEIGHT_MOBILE + HEADER_TOP_PADDING_MOBILE + theme.spacing[6],
      md: HEADER_INNER_HEIGHT + theme.spacing[6],
    },
  },
  brand: {
    alignItems: "center",
    gap: theme.spacing[4],
  },
  brandMark: {
    width: 86,
    height: 86,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colorScheme === "light" ? theme.colors.surface0 : HOME_PALETTE.panel,
    borderWidth: 1,
    borderColor: theme.colorScheme === "light" ? theme.colors.border : HOME_PALETTE.border,
    borderTopColor:
      theme.colorScheme === "light" ? theme.colors.border : TILE_ACCENTS.primary.border,
    borderBottomColor:
      theme.colorScheme === "light" ? theme.colors.border : TILE_ACCENTS.secondary.border,
    borderRadius: theme.borderRadius.lg,
  },
  brandMarkLight: {
    ...theme.shadow.sm,
  },
  brandCaption: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  brandName: {
    color: theme.colorScheme === "light" ? theme.colors.foreground : HOME_PALETTE.text,
    fontFamily: theme.fontFamily.mono,
    fontSize: theme.fontSize.sm,
    fontWeight: theme.fontWeight.semibold,
    letterSpacing: 2.2,
  },
  brandCaptionRule: {
    width: 20,
    height: 1,
    backgroundColor: homePrimary,
  },
  brandCaptionRuleLight: {
    backgroundColor: theme.colors.foregroundExtraMuted,
  },
  brandMeta: {
    color: theme.colorScheme === "light" ? theme.colors.foregroundExtraMuted : HOME_PALETTE.muted,
    fontFamily: theme.fontFamily.mono,
    fontSize: 9,
    fontWeight: theme.fontWeight.medium,
    letterSpacing: 1.8,
  },
  motionPreference: {
    marginTop: theme.spacing[4],
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[3],
  },
  tiles: {
    marginTop: { xs: theme.spacing[8], md: theme.spacing[12] },
    width: "100%",
    maxWidth: { xs: 452, md: 732 },
    flexDirection: "row",
    flexWrap: { xs: "wrap", md: "nowrap" },
    justifyContent: "center",
    gap: theme.spacing[3],
  },
  tile: {
    position: "relative",
    width: { xs: "100%", md: 236 },
    minHeight: { xs: 112, md: 156 },
    padding: { xs: theme.spacing[4], md: theme.spacing[4] + theme.spacing[1] },
    backgroundColor: theme.colorScheme === "light" ? theme.colors.surface0 : HOME_PALETTE.panel,
    borderWidth: 1,
    borderColor: theme.colorScheme === "light" ? theme.colors.border : HOME_PALETTE.border,
    borderRadius: theme.borderRadius.md,
    gap: { xs: theme.spacing[3], md: theme.spacing[4] + theme.spacing[1] },
    overflow: "hidden",
  },
  tileHovered: {
    backgroundColor:
      theme.colorScheme === "light" ? theme.colors.surface0 : HOME_PALETTE.panelHover,
    borderColor:
      theme.colorScheme === "light" ? theme.colors.borderAccent : HOME_PALETTE.borderHover,
    transform: [{ translateY: -3 }],
  },
  tilePressed: {
    opacity: 0.82,
    transform: [{ translateY: 0 }],
  },
  tileSignal: {
    position: "absolute",
    top: -1,
    left: theme.spacing[4] + theme.spacing[1],
    height: 2,
  },
  tileHeader: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
  },
  iconFrame: {
    width: 38,
    height: 38,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: theme.colorScheme === "light" ? theme.colors.surface0 : HOME_PALETTE.canvas,
    borderWidth: 1,
    borderColor: theme.colors.border,
    borderRadius: theme.borderRadius.base,
  },
  tileMeta: {
    flexDirection: "row",
    alignItems: "center",
    gap: theme.spacing[2],
  },
  tileIndex: {
    color: theme.colorScheme === "light" ? theme.colors.foregroundExtraMuted : HOME_PALETTE.muted,
    fontFamily: theme.fontFamily.mono,
    fontSize: 10,
    fontWeight: theme.fontWeight.medium,
    letterSpacing: 1.8,
  },
  tileText: {
    gap: theme.spacing[1],
  },
  tileTitle: {
    color: theme.colorScheme === "light" ? theme.colors.foreground : HOME_PALETTE.text,
    fontSize: 17,
    fontWeight: theme.fontWeight.medium,
    letterSpacing: -0.2,
  },
  tileDescription: {
    color: theme.colorScheme === "light" ? theme.colors.foregroundMuted : HOME_PALETTE.secondary,
    fontSize: theme.fontSize.sm,
    lineHeight: 20,
  },
}));
