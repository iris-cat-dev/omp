import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type ReactElement,
  type RefObject,
} from "react";
import { createPortal } from "react-dom";
import { useTranslation } from "react-i18next";
import {
  Dimensions,
  Modal,
  Platform,
  Pressable,
  StatusBar,
  StyleSheet as RNStyleSheet,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";
import { Keyframe, runOnJS } from "react-native-reanimated";
import { StyleSheet } from "react-native-unistyles";
import { FloatingScrollView, FloatingSurface } from "@/components/ui/floating";
import { isWeb } from "@/constants/platform";
import { getDesktopWindow } from "@/desktop/electron/window";
import type { KeyboardFocusScope } from "@/keyboard/actions";
import {
  getOverlayRoot,
  OverlayLayerProvider,
  useOverlayLayer,
  useWebOverlayRegistration,
} from "@/lib/overlay-root";
import {
  computePosition,
  getTransformOrigin,
  measureElement,
  type Alignment,
  type Placement,
  type Rect,
  type Size,
} from "./menu-anchor";

const SCROLL_CONTENT_STYLE = { flexGrow: 1 } as const;
const CONTENT_ENTERING_DURATION_MS = 150;

const contentEntering = new Keyframe({
  0: { opacity: 0, transform: [{ scale: 0.97 }] },
  100: { opacity: 1, transform: [{ scale: 1 }] },
}).duration(CONTENT_ENTERING_DURATION_MS);

const contentExiting = new Keyframe({
  0: { opacity: 1, transform: [{ scale: 1 }] },
  100: { opacity: 0, transform: [{ scale: 0.97 }] },
}).duration(100);

function releaseFixedMenuHeight(surfaceNativeID: string): void {
  if (!isWeb) return;
  document.getElementById(surfaceNativeID)?.style.removeProperty("height");
}

/**
 * Reanimated's web entering animation leaves an inline height snapshot on the measured surface.
 * Once the menu is open, height must return to content-sized so rows can grow in place — and so
 * a submenu page taller than the page it replaced is not clipped to the old height.
 *
 * `revision` is what makes that second case work: bump it whenever the rendered content changes
 * identity (a page push, for instance) and the snapshot is released again.
 */
function useReleaseFixedMenuHeight({
  contentSize,
  enabled,
  surfaceNativeID,
  revision,
}: {
  contentSize: Size | null;
  enabled: boolean;
  surfaceNativeID: string;
  revision?: string | number;
}): void {
  useEffect(() => {
    if (!enabled) return undefined;

    const release = () => {
      releaseFixedMenuHeight(surfaceNativeID);
      if (typeof requestAnimationFrame === "function") {
        requestAnimationFrame(() => releaseFixedMenuHeight(surfaceNativeID));
      }
    };
    const timers: ReturnType<typeof setTimeout>[] = [
      setTimeout(release, CONTENT_ENTERING_DURATION_MS),
    ];

    if (contentSize) {
      timers.push(setTimeout(release, 0));
    }

    return () => {
      for (const timer of timers) clearTimeout(timer);
    };
  }, [contentSize, enabled, surfaceNativeID, revision]);
}
function readViewportSize(): Size {
  if (isWeb && typeof window !== "undefined") {
    return { width: window.innerWidth, height: window.innerHeight };
  }
  const { width, height } = Dimensions.get("window");
  return { width, height };
}

function rectsEqual(a: Rect | null, b: Rect | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

function readWebElementRect(element: View): Rect | null {
  if (!isWeb || !("getBoundingClientRect" in element)) return null;
  const node = element as View & HTMLElement;
  if ("isConnected" in node && !node.isConnected) return null;
  const rect = node.getBoundingClientRect();
  return { x: rect.left, y: rect.top, width: rect.width, height: rect.height };
}

/**
 * Resolves where an anchored surface sits: measures the anchor, measures the content, and runs
 * the two through `computePosition`. Returns nulls until both measurements have landed, which is
 * why the surface renders off-screen at -9999 rather than at 0,0 on its first frame.
 */
export function useAnchoredPosition({
  open,
  anchorRect,
  anchorRef,
  side,
  align,
  offset,
  scrollable,
  maxHeight,
}: {
  open: boolean;
  anchorRect: Rect | null;
  anchorRef: React.RefObject<View | null>;
  side: Placement;
  align: Alignment;
  offset: number;
  scrollable: boolean;
  maxHeight?: number;
}) {
  const [viewport, setViewport] = useState<Size>(readViewportSize);
  const [triggerRect, setTriggerRect] = useState<Rect | null>(null);
  const [contentSize, setContentSize] = useState<Size | null>(null);
  const [position, setPosition] = useState<{ x: number; y: number } | null>(null);
  const [actualPlacement, setActualPlacement] = useState<Placement>(side);

  const visibleContentSize = useMemo(() => {
    if (!contentSize) return null;
    if (!scrollable) return contentSize;

    const viewportMaxHeight = Math.max(viewport.height - 16, 0);
    const resolvedMaxHeight =
      typeof maxHeight === "number" ? Math.min(maxHeight, viewportMaxHeight) : viewportMaxHeight;

    return {
      width: contentSize.width,
      height: Math.min(contentSize.height, resolvedMaxHeight),
    };
  }, [contentSize, scrollable, maxHeight, viewport.height]);

  useEffect(() => {
    if (!open) {
      setTriggerRect(null);
      setContentSize(null);
      setPosition(null);
      return undefined;
    }

    const pointAnchor = anchorRect !== null && anchorRect.width === 0 && anchorRect.height === 0;
    const statusBarHeight = Platform.OS === "android" ? (StatusBar.currentHeight ?? 0) : 0;
    let active = true;
    let rafId: number | null = null;
    let trailingRafId: number | null = null;
    let disposeDesktopResized: (() => void) | undefined;

    const syncViewport = () => {
      if (!active) return;
      const next = readViewportSize();
      setViewport((current) =>
        current.width === next.width && current.height === next.height ? current : next,
      );
    };

    const syncTrigger = () => {
      if (!active) return;
      if (pointAnchor) {
        if (anchorRect) {
          setTriggerRect((current) => (rectsEqual(current, anchorRect) ? current : anchorRect));
        }
        return;
      }
      const element = anchorRef.current;
      if (!element) {
        setTriggerRect((current) => {
          if (!anchorRect) return null;
          return rectsEqual(current, anchorRect) ? current : anchorRect;
        });
        return;
      }
      const syncWebRect = readWebElementRect(element);
      if (syncWebRect) {
        setTriggerRect((current) => (rectsEqual(current, syncWebRect) ? current : syncWebRect));
        return;
      }
      void measureElement(element).then((rect) => {
        if (!active) return undefined;
        const measured = { ...rect, y: rect.y + statusBarHeight };
        setTriggerRect((current) => (rectsEqual(current, measured) ? current : measured));
        return undefined;
      });
    };

    const syncAll = () => {
      syncViewport();
      syncTrigger();
    };

    const scheduleSync = () => {
      syncAll();
      if (!isWeb || typeof requestAnimationFrame !== "function") return;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (trailingRafId !== null) cancelAnimationFrame(trailingRafId);
      // Windows maximize/restore can report window resize a frame before DOM flex layout settles.
      rafId = requestAnimationFrame(() => {
        rafId = null;
        syncAll();
        trailingRafId = requestAnimationFrame(() => {
          trailingRafId = null;
          syncAll();
        });
      });
    };

    // Seed synchronously from any press snapshot so the first paint has zero layout flash,
    // then keep tracking live anchor & viewport geometry while open.
    if (anchorRect) {
      setTriggerRect((current) => (rectsEqual(current, anchorRect) ? current : anchorRect));
    }
    syncAll();

    const dimensionsSub = Dimensions.addEventListener("change", scheduleSync);
    const cleanups: Array<() => void> = [() => dimensionsSub.remove()];

    if (isWeb && typeof window !== "undefined") {
      window.addEventListener("resize", scheduleSync);
      window.addEventListener("scroll", scheduleSync, true);
      cleanups.push(() => {
        window.removeEventListener("resize", scheduleSync);
        window.removeEventListener("scroll", scheduleSync, true);
      });

      const visualViewport = window.visualViewport;
      if (visualViewport) {
        visualViewport.addEventListener("resize", scheduleSync);
        visualViewport.addEventListener("scroll", scheduleSync);
        cleanups.push(() => {
          visualViewport.removeEventListener("resize", scheduleSync);
          visualViewport.removeEventListener("scroll", scheduleSync);
        });
      }

      if (!pointAnchor && typeof ResizeObserver !== "undefined") {
        const observer = new ResizeObserver(scheduleSync);
        const triggerNode = anchorRef.current as (View & HTMLElement) | null;
        if (triggerNode && typeof Element !== "undefined" && triggerNode instanceof Element) {
          observer.observe(triggerNode);
        }
        if (typeof document !== "undefined" && document.documentElement) {
          observer.observe(document.documentElement);
        }
        cleanups.push(() => observer.disconnect());
      }

      const desktopWindow = getDesktopWindow();
      if (desktopWindow && typeof desktopWindow.onResized === "function") {
        void Promise.resolve(desktopWindow.onResized(scheduleSync))
          .then((dispose) => {
            if (!active) dispose();
            else disposeDesktopResized = dispose;
            return undefined;
          })
          .catch(() => undefined);
      }
    }

    return () => {
      active = false;
      if (rafId !== null) cancelAnimationFrame(rafId);
      if (trailingRafId !== null) cancelAnimationFrame(trailingRafId);
      disposeDesktopResized?.();
      for (const cleanup of cleanups) cleanup();
    };
  }, [anchorRect, anchorRef, open]);

  useEffect(() => {
    if (!triggerRect || !visibleContentSize) return;

    // measureInWindow and Modal both use full-screen coordinates, so the display area starts at 0.
    const result = computePosition({
      triggerRect,
      contentSize: visibleContentSize,
      displayArea: { x: 0, y: 0, width: viewport.width, height: viewport.height },
      placement: side,
      alignment: align,
      offset,
    });

    setPosition({ x: result.x, y: result.y });
    setActualPlacement(result.actualPlacement);
  }, [triggerRect, visibleContentSize, side, align, offset, viewport.width, viewport.height]);

  const onContentLayout = useCallback(
    (event: { nativeEvent: { layout: { width: number; height: number } } }) => {
      const { width, height } = event.nativeEvent.layout;
      setContentSize((current) => {
        if (current && current.width === width && current.height === height) return current;
        return { width, height };
      });
    },
    [],
  );

  return { position, actualPlacement, contentSize, visibleContentSize, viewport, onContentLayout };
}

export interface AnchoredSurfaceProps {
  open: boolean;
  onClose: () => void;
  onExited?: () => void;
  anchorRect: Rect | null;
  anchorRef: React.RefObject<View | null>;
  side?: Placement;
  align?: Alignment;
  offset?: number;
  width?: number;
  minWidth?: number;
  maxWidth?: number;
  maxHeight?: number;
  fullWidth?: boolean;
  horizontalPadding?: number;
  scrollable?: boolean;
  positionOffset?: { x: number; y: number };
  /** Bump when the rendered content changes identity, so the height snapshot is released. */
  revision?: string | number;
  /** A submenu sits inside its parent's overlay and must not paint a second backdrop. */
  backdrop?: boolean;
  /**
   * Hover tracking for the surface box, per docs/hover.md: plain View, pointer events, never
   * a Pressable. Web-only by nature, which is all a flyout needs.
   */
  onPointerEnter?: () => void;
  onPointerLeave?: () => void;
  testID?: string;
  keyboardFocusScope?: KeyboardFocusScope;
  children: ReactElement;
}

/**
 * One floating menu surface, positioned against an anchor. The root menu renders one of these
 * against its trigger; every open submenu renders another against the row that opened it.
 */
export function AnchoredSurface({
  open,
  onClose,
  onExited,
  anchorRect,
  anchorRef,
  side = "bottom",
  align = "start",
  offset = 4,
  width,
  minWidth = 180,
  maxWidth,
  maxHeight,
  fullWidth = false,
  horizontalPadding = 16,
  scrollable = false,
  positionOffset,
  revision,
  backdrop = true,
  onPointerEnter,
  onPointerLeave,
  testID,
  keyboardFocusScope,
  children,
}: AnchoredSurfaceProps): ReactElement | null {
  const { t } = useTranslation();
  const surfaceNativeID = useId();
  const { position, actualPlacement, contentSize, visibleContentSize, viewport, onContentLayout } =
    useAnchoredPosition({
      open,
      anchorRect,
      anchorRef,
      side,
      align,
      offset,
      scrollable,
      maxHeight,
    });
  const resizeObserverRef = useRef<ResizeObserver | null>(null);
  const setMeasuredRef = useCallback(
    (node: View | null) => {
      resizeObserverRef.current?.disconnect();
      resizeObserverRef.current = null;
      if (!isWeb || !node || typeof ResizeObserver === "undefined") return;
      const element = node as unknown as HTMLElement;
      const observer = new ResizeObserver(measure);
      function measure() {
        if (resizeObserverRef.current !== observer || !element.isConnected) return;
        const measuredWidth = element.offsetWidth;
        const measuredHeight = element.offsetHeight;
        if (measuredWidth === 0 || measuredHeight === 0) return;
        onContentLayout({
          nativeEvent: { layout: { width: measuredWidth, height: measuredHeight } },
        });
      }
      observer.observe(element);
      resizeObserverRef.current = observer;
      // Background tabs can defer ResizeObserver's initial notification indefinitely.
      queueMicrotask(measure);
    },
    [onContentLayout],
  );

  useReleaseFixedMenuHeight({
    contentSize,
    enabled: open,
    surfaceNativeID,
    revision,
  });

  useEffect(() => {
    if (!isWeb || !open || !contentSize || typeof document === "undefined") return undefined;
    const frame = requestAnimationFrame(() => {
      const surface = document.getElementById(surfaceNativeID);
      // A live menu can change height as its rows update. Treat that as a layout change,
      // not a new open, while the user already has a focused control inside the surface.
      if (!surface || surface.contains(document.activeElement)) return;
      surface
        .querySelector<HTMLElement>('[data-menu-item="true"]:not([data-menu-disabled="true"])')
        ?.focus();
    });
    return () => cancelAnimationFrame(frame);
  }, [contentSize, open, surfaceNativeID]);

  const frameStyle = useMemo<StyleProp<ViewStyle>>(() => {
    const resolvedWidthStyle: ViewStyle = fullWidth
      ? { width: viewport.width - horizontalPadding * 2 }
      : {
          ...(typeof width === "number" ? { width } : null),
          ...(typeof minWidth === "number" ? { minWidth } : null),
          ...(typeof maxWidth === "number" ? { maxWidth } : null),
        };
    return [
      resolvedWidthStyle,
      {
        position: "absolute" as const,
        top: (position?.y ?? -9999) + (positionOffset?.y ?? 0),
        left: (fullWidth ? horizontalPadding : (position?.x ?? -9999)) + (positionOffset?.x ?? 0),
        transformOrigin: getTransformOrigin(actualPlacement, align),
      },
    ];
  }, [
    fullWidth,
    horizontalPadding,
    viewport.width,
    width,
    minWidth,
    maxWidth,
    position?.x,
    position?.y,
    positionOffset?.x,
    positionOffset?.y,
    actualPlacement,
    align,
  ]);

  const scrollViewportStyle = useMemo(
    () => [visibleContentSize ? { height: visibleContentSize.height } : null],
    [visibleContentSize],
  );
  const surfaceDataSet = useMemo(
    () => ({
      menuSurface: "true",
      ...(keyboardFocusScope ? { keyboardScope: keyboardFocusScope } : null),
    }),
    [keyboardFocusScope],
  );

  if (!open) return null;

  const measured = (
    <View
      collapsable={false}
      ref={setMeasuredRef}
      onLayout={onContentLayout}
      onPointerEnter={onPointerEnter}
      onPointerLeave={onPointerLeave}
    >
      {children}
    </View>
  );

  return (
    <>
      {backdrop ? (
        <Pressable
          {...{ onContextMenu: onClose }}
          accessibilityRole="button"
          accessibilityLabel={t("menu.backdrop")}
          style={styles.backdrop}
          onPress={onClose}
          testID={testID ? `${testID}-backdrop` : undefined}
        />
      ) : null}
      <FloatingSurface
        collapsable={false}
        tabIndex={-1}
        nativeID={surfaceNativeID}
        testID={testID}
        dataSet={surfaceDataSet}
        style={styles.content}
        frameStyle={frameStyle}
        entering={contentEntering}
        exiting={
          isWeb || !onExited
            ? undefined
            : contentExiting.withCallback((finished) => {
                "worklet";
                if (finished) {
                  runOnJS(onExited)();
                }
              })
        }
      >
        {scrollable ? (
          <FloatingScrollView
            bounces={false}
            showsVerticalScrollIndicator
            style={scrollViewportStyle}
            contentContainerStyle={SCROLL_CONTENT_STYLE}
          >
            {measured}
          </FloatingScrollView>
        ) : (
          measured
        )}
      </FloatingSurface>
    </>
  );
}

/**
 * The full-screen layer every floating menu surface lives in: a web portal into the overlay
 * root, or a transparent Modal on native. Submenus render inside their parent's layer rather
 * than opening another one, so there is exactly one Modal per menu no matter how deep it goes.
 */
export function MenuOverlay({
  visible,
  onClose,
  restoreFocusRef,
  passThrough = false,
  children,
}: {
  visible: boolean;
  onClose: () => void;
  restoreFocusRef?: RefObject<View | null>;
  /** A hover preview stays pointer-transparent outside its surface and never takes focus. */
  passThrough?: boolean;
  children: ReactElement | null;
}): ReactElement | null {
  const floatingLayer = useOverlayLayer("floating");

  const handleWebOverlayKeyDown = useCallback(
    (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        onClose();
        return true;
      }

      const target = event.target instanceof Element ? event.target : null;
      const surface = target?.closest<HTMLElement>('[data-menu-surface="true"]');
      if (!surface) return false;
      const items = Array.from(
        surface.querySelectorAll<HTMLElement>(
          '[data-menu-item="true"]:not([data-menu-disabled="true"])',
        ),
      );
      if (items.length === 0) return false;
      const currentIndex = items.findIndex((item) => item === document.activeElement);
      let nextIndex: number | null = null;
      if (event.key === "ArrowDown")
        nextIndex = currentIndex < 0 ? 0 : (currentIndex + 1) % items.length;
      if (event.key === "ArrowUp")
        nextIndex =
          currentIndex < 0 ? items.length - 1 : (currentIndex - 1 + items.length) % items.length;
      if (event.key === "Home") nextIndex = 0;
      if (event.key === "End") nextIndex = items.length - 1;
      if (nextIndex !== null) {
        event.preventDefault();
        event.stopPropagation();
        items[nextIndex]?.focus();
        return true;
      }
      if ((event.key === "Enter" || event.key === " ") && currentIndex >= 0) {
        event.preventDefault();
        event.stopPropagation();
        items[currentIndex]?.click();
        return true;
      }
      return false;
    },
    [onClose],
  );
  const setWebOverlayScope = useWebOverlayRegistration({
    active: isWeb && visible && !passThrough,
    layer: floatingLayer,
    onKeyDown: handleWebOverlayKeyDown,
    restoreFocusRef,
  });

  if (!visible) return null;
  const pointerEvents = passThrough ? "box-none" : "auto";

  const overlay = (
    <OverlayLayerProvider layer={floatingLayer}>
      <View
        {...{
          onContextMenu: (event: { preventDefault?: () => void }) => event.preventDefault?.(),
        }}
        ref={setWebOverlayScope}
        collapsable={false}
        pointerEvents={isWeb ? pointerEvents : undefined}
        style={[
          styles.overlay,
          isWeb ? styles.overlayWeb : null,
          isWeb ? { zIndex: floatingLayer } : null,
        ]}
      >
        {children}
      </View>
    </OverlayLayerProvider>
  );

  if (isWeb && typeof document !== "undefined") {
    return createPortal(overlay, getOverlayRoot());
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="none"
      statusBarTranslucent={Platform.OS === "android"}
      onRequestClose={onClose}
    >
      {overlay}
    </Modal>
  );
}

const styles = StyleSheet.create((theme) => ({
  overlay: {
    flex: 1,
  },
  overlayWeb: {
    ...RNStyleSheet.absoluteFillObject,
  },
  backdrop: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  content: {
    backgroundColor: theme.colors.popover,
    borderWidth: 1,
    borderColor: theme.colors.borderAccent,
    borderRadius: theme.borderRadius.lg,
    overflow: "hidden",
    ...theme.shadow.md,
  },
}));
