import { useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { Modal, StyleSheet, Text, View } from "react-native";

import {
  cameraScannerContextCopyKey,
  type CameraScannerCopyKey,
  cameraScannerText,
  resolveCameraScannerLocale,
} from "./camera-scanner-copy";
import {
  CAMERA_SCANNER_PREVIEW_BACKGROUND,
  CAMERA_SCANNER_SUPPORTED_ORIENTATIONS,
  CAMERA_SCANNER_TARGET_BORDER,
  type CameraScannerBarcodeResult,
  CameraScannerCameraView,
  CameraScannerState,
  type CameraScannerPort,
  type CameraScannerTranslate,
  useCameraScannerSession,
} from "./camera-scanner-session";

import {
  normalizeScanValue,
  type ScannerCaptureContext,
} from "@/core/peripherals/scanner";
import { PosButton } from "@/ui/controls/pos-button";
import { PosPressable } from "@/ui/controls/pos-pressable";
import { createPosStyles, posRadius, usePosThemeVersion } from "@/ui/theme";

export {
  CAMERA_SCANNER_MIN_TOUCH_TARGET,
  type CameraScannerPort,
} from "./camera-scanner-session";

export type CameraScannerModalProps = Readonly<{
  visible: boolean;
  context: ScannerCaptureContext;
  scanner: CameraScannerPort;
  onScan(value: string): void;
  onClose(): void;
}>;

/**
 * 相机是 HID 的兜底输入，不改变当前路由上下文；条码仍必须先由 scanner 接受。
 * 扫描成功后立即关闭，避免原生回调抖动造成重复加购或重复授权。
 */
export function CameraScannerModal({
  context,
  onClose,
  onScan,
  scanner,
  visible,
}: CameraScannerModalProps) {
  usePosThemeVersion();
  const { i18n } = useTranslation();
  const locale = resolveCameraScannerLocale(
    i18n.resolvedLanguage ?? i18n.language,
  );
  const t: CameraScannerTranslate = (key) => cameraScannerText(locale, key);
  const deliveredRef = useRef(false);
  const closingRef = useRef(false);
  const copyKeys = contextCopyKeys(context);
  const {
    availability,
    cameraStartedRef,
    deactivateSession,
    facing,
    handleMountUnavailable,
    permissionDenied,
    permissionGranted,
    requestCameraPermission,
    showCamera,
    switchFacing,
  } = useCameraScannerSession({
    scanner,
    visible,
  });

  const close = useCallback(() => {
    if (closingRef.current) return;
    closingRef.current = true;
    deactivateSession();
    onClose();
  }, [deactivateSession, onClose]);

  useEffect(() => {
    if (!visible) {
      deactivateSession();
      return;
    }
    deliveredRef.current = false;
    closingRef.current = false;
  }, [deactivateSession, visible]);

  const handleBarcodeScanned = useCallback(
    (result: CameraScannerBarcodeResult) => {
      if (
        !cameraStartedRef.current ||
        deliveredRef.current ||
        closingRef.current
      ) {
        return;
      }
      const rawValue = result.data ?? "";
      // 开通码 parser 必须看见未经 Unicode trim 的原文，才能先拒绝所有非 ASCII 字符。
      const value =
        context === "device-activation"
          ? rawValue
          : normalizeScanValue(rawValue);
      if (!value || !scanner.acceptCameraText(value)) {
        return;
      }
      deliveredRef.current = true;
      try {
        void Promise.resolve(onScan(value)).catch(() => undefined);
      } catch {
        // 单次模式无论业务回调结果如何都必须释放相机，避免卡在不可重试状态。
      }
      close();
    },
    [cameraStartedRef, close, context, onScan, scanner],
  );

  return (
    <Modal
      animationType="fade"
      onRequestClose={close}
      presentationStyle="overFullScreen"
      statusBarTranslucent
      supportedOrientations={CAMERA_SCANNER_SUPPORTED_ORIENTATIONS}
      transparent
      visible={visible}
    >
      <View accessibilityViewIsModal style={styles.backdrop} testID="camera-scanner-modal">
        <PosPressable
          accessible={false}
          onPress={close}
          sound="navigate"
          style={styles.backdropDismissArea}
          testID="camera-scanner-backdrop"
        />
        <View style={styles.panel}>
          <Text style={styles.eyebrow}>{t("header.eyebrow")}</Text>
          <Text style={styles.title}>{contextLabel(context, t)}</Text>
          <Text style={styles.description}>{t(copyKeys.description)}</Text>

          {showCamera ? (
            <View style={styles.previewFrame}>
              <CameraScannerCameraView
                accessibilityLabel={t("preview.label")}
                facing={facing}
                onBarcodeScanned={handleBarcodeScanned}
                onMountUnavailable={handleMountUnavailable}
                style={styles.preview}
              />
              {cameraScannerTargetShape(context) === "square" ? (
                // 二维码（设备注册码）用居中的正方形取景框，引导店员把整个码放进框里。
                <View pointerEvents="none" style={styles.squareTargetLayer}>
                  <View style={styles.squareTarget} testID="camera-scanner-target-square" />
                </View>
              ) : (
                <View pointerEvents="none" style={styles.target} testID="camera-scanner-target" />
              )}
            </View>
          ) : (
            <CameraScannerState
              availability={availability}
              permissionGranted={permissionGranted}
              permissionDenied={permissionDenied}
              permissionDeniedBodyKey={copyKeys.permissionDenied}
              onRequestPermission={requestCameraPermission}
              stateStyle={styles.stateSpacing}
              t={t}
              unavailableBodyKey={copyKeys.unavailable}
            />
          )}

          <View style={styles.actions}>
            {showCamera ? (
              <PosButton
                icon="camera-flip-outline"
                label={t("action.switchCamera")}
                onPress={switchFacing}
                sound="navigate"
                style={styles.action}
                testID="camera-scanner-switch-camera"
              />
            ) : null}
            <PosButton
              accessibilityLabel={t("action.closeLabel")}
              icon="close"
              label={t("action.cancel")}
              onPress={close}
              sound="navigate"
              style={styles.action}
              testID="camera-scanner-close"
            />
          </View>
        </View>
      </View>
    </Modal>
  );
}

/**
 * 取景框形状：二维码场景用正方形，商品等一维条码场景沿用横向长条。
 * 只是视觉引导；原生相机仍在整个预览画面里识别，不会因框的形状漏扫。
 */
export function cameraScannerTargetShape(
  context: ScannerCaptureContext,
): "square" | "strip" {
  // 员工码既可能是一维条码也可能是二维码（员工 App 里两种都能选），用正方形两种都放得下。
  return context === "device-activation" ||
    context === "emergency-qr" ||
    context === "cashier-login"
    ? "square"
    : "strip";
}

/** 登录页还能用扫码枪和键盘，说明文字不能照搬商品扫码的「不会使用手动输入」「防止误入账」。 */
function contextCopyKeys(context: ScannerCaptureContext): Readonly<{
  description: CameraScannerCopyKey;
  permissionDenied: CameraScannerCopyKey;
  unavailable: CameraScannerCopyKey;
}> {
  return context === "cashier-login"
    ? {
        description: "description.cashier-login",
        permissionDenied: "permission.denied.body.cashier-login",
        unavailable: "unavailable.body.cashier-login",
      }
    : {
        description: "description",
        permissionDenied: "permission.denied.body",
        unavailable: "unavailable.body",
      };
}

function contextLabel(
  context: ScannerCaptureContext,
  t: CameraScannerTranslate,
): string {
  return t(cameraScannerContextCopyKey(context));
}

const styles = createPosStyles((colors) => ({
  action: { flex: 1, minWidth: 0 },
  actions: { flexDirection: "row", gap: 12 },
  backdrop: {
    alignItems: "center",
    backgroundColor: colors.overlay,
    flex: 1,
    justifyContent: "center",
    padding: 24,
  },
  backdropDismissArea: {
    ...StyleSheet.absoluteFillObject,
  },
  description: {
    color: colors.mutedInk,
    fontSize: 15,
    fontWeight: "600",
    lineHeight: 22,
    marginTop: 6,
  },
  eyebrow: { color: colors.accent, fontSize: 12.5, fontWeight: "900", letterSpacing: 1.2 },
  panel: {
    backgroundColor: colors.surface,
    borderRadius: posRadius.sheet,
    maxWidth: 880,
    padding: 24,
    shadowColor: colors.shadow,
    shadowOffset: { height: 8, width: 0 },
    shadowOpacity: 0.24,
    shadowRadius: 20,
    width: "100%",
  },
  preview: { flex: 1 },
  previewFrame: {
    // 取景框固定深色底，不跟主题。
    backgroundColor: CAMERA_SCANNER_PREVIEW_BACKGROUND,
    borderRadius: posRadius.large,
    height: 340,
    marginVertical: 18,
    overflow: "hidden",
    position: "relative",
  },
  // 预览高 340：正方形边长 240，上下各留 50，横向居中。
  squareTarget: {
    borderColor: CAMERA_SCANNER_TARGET_BORDER,
    borderRadius: 10,
    borderWidth: 2,
    height: 240,
    width: 240,
  },
  squareTargetLayer: {
    ...StyleSheet.absoluteFillObject,
    alignItems: "center",
    justifyContent: "center",
  },
  stateSpacing: { marginVertical: 18 },
  target: {
    borderColor: CAMERA_SCANNER_TARGET_BORDER,
    borderRadius: 6,
    borderWidth: 2,
    bottom: "32%",
    left: "10%",
    position: "absolute",
    right: "10%",
    top: "32%",
  },
  title: { color: colors.ink, fontSize: 26, fontWeight: "900", marginTop: 4 },
}));
