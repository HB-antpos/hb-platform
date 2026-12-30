import {
  CameraView,
  useCameraPermissions,
  type BarcodeScanningResult,
  type BarcodeType,
} from "expo-camera";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Platform,
  Text,
  View,
  type StyleProp,
  type ViewStyle,
} from "react-native";

import type { CameraScannerCopyKey } from "./camera-scanner-copy";

import { PosButton } from "@/ui/controls/pos-button";
import {
  createPosStyles,
  posColors,
  posRadius,
  usePosThemeVersion,
} from "@/ui/theme";

/** 相机扫码界面里按钮与状态条的最小高度（收银场景的常规按钮从 56 起）。 */
export const CAMERA_SCANNER_MIN_TOUCH_TARGET = 56;
/**
 * 取景框固定深色底、白色对准框，不跟随主题：相机画面没出来之前和画面四周都应该是暗的，
 * 对准框压在实时画面上，只有白色在各种商品包装上都看得清。
 */
export const CAMERA_SCANNER_PREVIEW_BACKGROUND = "#0A1723";
export const CAMERA_SCANNER_TARGET_BORDER = "#FFFFFF";
export const CAMERA_SCANNER_SUPPORTED_ORIENTATIONS = [
  "landscape-left",
  "landscape-right",
] satisfies ("landscape-left" | "landscape-right")[];

export const CAMERA_SCANNER_BARCODE_TYPES: BarcodeType[] = [
  "ean13",
  "code128",
  "qr",
];

/** 相机功能只依赖扫描公共边界，禁止把会话或授权资料传入 UI。 */
export type CameraScannerPort = Pick<
  import("@/core/peripherals/scanner").HidScannerRouter,
  "acceptCameraText" | "startCamera" | "stopCamera"
>;

export type CameraScannerFacing = "back" | "front";

/**
 * 所有相机扫码共用的镜头方向，默认前置：平板固定在支架上时前置镜头正对收银员，后置常对着墙。
 * 切换后只在本次启动内记住，换页面再打开也不用重切；重开 App 回到前置。
 */
let lastFacing: CameraScannerFacing = "front";

export type NativeAvailability = "checking" | "ready" | "unavailable";

export type CameraScannerBarcodeResult = BarcodeScanningResult;

export type CameraScannerTranslate = (key: CameraScannerCopyKey) => string;

const cameraSessionOwnerByPort = new WeakMap<CameraScannerPort, symbol>();

function releaseOwnedCameraSession(
  scanner: CameraScannerPort,
  token: symbol,
): boolean {
  if (cameraSessionOwnerByPort.get(scanner) !== token) return false;
  cameraSessionOwnerByPort.delete(scanner);
  void scanner.stopCamera();
  return true;
}

export function useCameraScannerSession({
  scanner,
  visible,
}: Readonly<{
  scanner: CameraScannerPort;
  visible: boolean;
}>) {
  const [permission, requestPermission] = useCameraPermissions();
  const [availability, setAvailability] =
    useState<NativeAvailability>("checking");
  const [cameraStarted, setCameraStarted] = useState(false);
  const cameraStartedRef = useRef(false);
  const cameraSessionTokenRef = useRef<symbol | null>(null);
  const permissionRequestTokenRef = useRef<symbol | null>(null);
  const sessionGenerationRef = useRef(0);
  const [facing, setFacing] = useState<CameraScannerFacing>(lastFacing);
  const facingFallbackUsedRef = useRef(false);

  const stopCamera = useCallback(() => {
    const token = cameraSessionTokenRef.current;
    cameraSessionTokenRef.current = null;
    if (cameraStartedRef.current) {
      cameraStartedRef.current = false;
      setCameraStarted(false);
    }
    if (token) releaseOwnedCameraSession(scanner, token);
  }, [scanner]);

  const deactivateSession = useCallback(() => {
    sessionGenerationRef.current += 1;
    permissionRequestTokenRef.current = null;
    stopCamera();
  }, [stopCamera]);

  const markCameraUnavailable = useCallback(() => {
    deactivateSession();
    setAvailability("unavailable");
  }, [deactivateSession]);

  useEffect(() => {
    if (!visible) {
      setAvailability("checking");
      deactivateSession();
      return;
    }
    // 设置页、注册页的弹窗一直挂载着，每次打开都要重新取别的页面最后切到的方向。
    setFacing(lastFacing);
    facingFallbackUsedRef.current = false;
  }, [deactivateSession, visible]);

  const changeFacing = useCallback(() => {
    const next = facing === "back" ? "front" : "back";
    lastFacing = next;
    setFacing(next);
  }, [facing]);

  const switchFacing = useCallback(() => {
    // 手动切到打不开的方向时，仍允许自动退回能用的那个，不能让相机就此停掉。
    facingFallbackUsedRef.current = false;
    changeFacing();
  }, [changeFacing]);

  const handleMountUnavailable = useCallback(() => {
    // 有的平板只有一个方向的镜头：先自动换另一个方向试一次，两个都打不开才算相机不可用。
    if (!facingFallbackUsedRef.current) {
      facingFallbackUsedRef.current = true;
      changeFacing();
      return;
    }
    // 原生 view 启动失败时不允许回调继续被当作有效扫码。
    markCameraUnavailable();
  }, [changeFacing, markCameraUnavailable]);

  useEffect(() => {
    if (!visible || !permission?.granted) {
      setAvailability("checking");
      return;
    }

    // expo-camera 的 isAvailableAsync 仅在 Web 实现；iOS 由相机视图挂载结果判断真实能力。
    if (Platform.OS !== "web") {
      setAvailability("ready");
      return;
    }

    let cancelled = false;
    const checkNativeCamera = CameraView.isAvailableAsync;
    if (typeof checkNativeCamera !== "function") {
      setAvailability("unavailable");
      return;
    }
    void checkNativeCamera()
      .then((isAvailable) => {
        if (!cancelled) {
          setAvailability(isAvailable ? "ready" : "unavailable");
        }
      })
      .catch(() => {
        // Development Build 缺少原生模块或模拟器无相机时必须保持关闭状态。
        if (!cancelled) setAvailability("unavailable");
      });
    return () => {
      cancelled = true;
    };
  }, [permission?.granted, visible]);

  useEffect(() => {
    if (!visible || !permission?.granted || availability !== "ready") {
      stopCamera();
      return;
    }

    let cancelled = false;
    const generation = sessionGenerationRef.current;
    const token = Symbol("camera-scanner-session");
    cameraSessionOwnerByPort.set(scanner, token);
    cameraSessionTokenRef.current = token;

    const startCamera = async (): Promise<void> => {
      try {
        await scanner.startCamera();
        const ownsCamera = cameraSessionOwnerByPort.get(scanner) === token;
        if (
          cancelled ||
          generation !== sessionGenerationRef.current ||
          !ownsCamera
        ) {
          if (ownsCamera) {
            releaseOwnedCameraSession(scanner, token);
          } else if (!cameraSessionOwnerByPort.has(scanner)) {
            // 已关闭且没有新会话接管时，清理由旧启动迟到恢复的底层相机。
            void scanner.stopCamera();
          }
          return;
        }
        cameraStartedRef.current = true;
        setCameraStarted(true);
      } catch {
        const ownsCamera = cameraSessionOwnerByPort.get(scanner) === token;
        if (ownsCamera) releaseOwnedCameraSession(scanner, token);
        if (cameraSessionTokenRef.current === token) {
          cameraSessionTokenRef.current = null;
        }
        if (!cancelled && generation === sessionGenerationRef.current) {
          setAvailability("unavailable");
        }
      }
    };
    void startCamera();
    return () => {
      cancelled = true;
      if (cameraSessionTokenRef.current === token) {
        cameraSessionTokenRef.current = null;
        if (cameraStartedRef.current) {
          cameraStartedRef.current = false;
          setCameraStarted(false);
        }
      }
      releaseOwnedCameraSession(scanner, token);
    };
  }, [availability, permission?.granted, scanner, stopCamera, visible]);

  const requestCameraPermission = useCallback(() => {
    if (permissionRequestTokenRef.current) return;
    const generation = sessionGenerationRef.current;
    const token = Symbol("camera-permission-request");
    permissionRequestTokenRef.current = token;
    const finishRequest = () => {
      if (permissionRequestTokenRef.current !== token) return false;
      permissionRequestTokenRef.current = null;
      return true;
    };
    const handleFailure = () => {
      if (
        finishRequest() &&
        generation === sessionGenerationRef.current
      ) {
        markCameraUnavailable();
      }
    };
    try {
      void Promise.resolve(requestPermission()).then(finishRequest, handleFailure);
    } catch {
      handleFailure();
    }
  }, [markCameraUnavailable, requestPermission]);

  return {
    availability,
    cameraStarted,
    cameraStartedRef,
    deactivateSession,
    facing,
    handleMountUnavailable,
    permissionDenied: permission?.status === "denied",
    permissionGranted: Boolean(permission?.granted),
    requestCameraPermission,
    showCamera: Boolean(
      visible && permission?.granted && availability === "ready" && cameraStarted,
    ),
    switchFacing,
  } as const;
}

export function CameraScannerCameraView({
  accessibilityLabel,
  facing,
  onBarcodeScanned,
  onMountUnavailable,
  style,
  testID = "camera-scanner-preview",
}: Readonly<{
  accessibilityLabel: string;
  facing: CameraScannerFacing;
  onBarcodeScanned(result: BarcodeScanningResult): void;
  onMountUnavailable(): void;
  style: StyleProp<ViewStyle>;
  testID?: string;
}>) {
  usePosThemeVersion();
  return (
    <CameraView
      accessibilityLabel={accessibilityLabel}
      active
      barcodeScannerSettings={{
        barcodeTypes: CAMERA_SCANNER_BARCODE_TYPES,
      }}
      facing={facing}
      onBarcodeScanned={onBarcodeScanned}
      onMountError={onMountUnavailable}
      style={style}
      testID={testID}
    />
  );
}

export function CameraScannerState({
  availability,
  onRequestPermission,
  permissionDenied,
  permissionGranted,
  permissionDeniedBodyKey = "permission.denied.body",
  stateStyle,
  t,
  unavailableBodyKey = "unavailable.body",
}: Readonly<{
  availability: NativeAvailability;
  permissionDenied: boolean;
  permissionGranted: boolean;
  onRequestPermission(): void;
  /** 「被拒」「打不开」的说明按场景替换，例如登录页要告诉收银员还能用扫码枪或键盘。 */
  permissionDeniedBodyKey?: CameraScannerCopyKey;
  unavailableBodyKey?: CameraScannerCopyKey;
  stateStyle?: StyleProp<ViewStyle>;
  t: CameraScannerTranslate;
}>) {
  usePosThemeVersion();
  if (permissionDenied) {
    return (
      <View
        accessibilityRole="alert"
        style={[styles.state, stateStyle]}
        testID="camera-scanner-permission-denied"
      >
        <Text style={styles.stateTitle}>{t("permission.denied.title")}</Text>
        <Text style={styles.stateCopy}>{t(permissionDeniedBodyKey)}</Text>
      </View>
    );
  }

  if (availability === "unavailable") {
    return (
      <View
        accessibilityRole="alert"
        style={[styles.state, stateStyle]}
        testID="camera-scanner-unavailable"
      >
        <Text style={styles.stateTitle}>{t("unavailable.title")}</Text>
        <Text style={styles.stateCopy}>{t(unavailableBodyKey)}</Text>
      </View>
    );
  }

  if (!permissionGranted) {
    return (
      <View
        style={[styles.state, stateStyle]}
        testID="camera-scanner-permission-request-state"
      >
        <Text style={styles.stateTitle}>{t("permission.required.title")}</Text>
        <Text style={styles.stateCopy}>{t("permission.required.body")}</Text>
        <PosButton
          icon="camera-outline"
          label={t("action.continue")}
          onPress={onRequestPermission}
          size="medium"
          style={styles.permissionButton}
          testID="camera-scanner-request-permission"
          tone="primary"
        />
      </View>
    );
  }

  if (availability === "checking") {
    return (
      <View
        accessibilityLiveRegion="polite"
        style={[styles.state, stateStyle]}
        testID="camera-scanner-starting"
      >
        <ActivityIndicator color={posColors.orange} />
        <Text style={styles.stateTitle}>{t("checking")}</Text>
      </View>
    );
  }

  return (
    <View
      accessibilityLiveRegion="polite"
      style={[styles.state, stateStyle]}
      testID="camera-scanner-starting"
    >
      <ActivityIndicator color={posColors.orange} />
      <Text style={styles.stateTitle}>{t("starting")}</Text>
    </View>
  );
}

const styles = createPosStyles((colors) => ({
  permissionButton: {
    alignSelf: "flex-start",
    marginTop: 16,
    minHeight: CAMERA_SCANNER_MIN_TOUCH_TARGET,
  },
  state: {
    alignItems: "flex-start",
    backgroundColor: colors.canvas,
    borderRadius: posRadius.medium,
    justifyContent: "center",
    minHeight: 200,
    padding: 20,
  },
  stateCopy: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
    marginTop: 8,
  },
  stateTitle: { color: colors.ink, fontSize: 18, fontWeight: "900" },
}));
