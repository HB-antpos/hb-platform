// 平板位置小地图：用 RN 自带的 Image 拼 3×3 张 OpenStreetMap 瓦片，叠定位点和精度圈。
// 不引入地图原生库（能走 OTA）；只有用户点了「显示地图」才挂载，才会去请求瓦片。
import { useEffect, useMemo, useState } from "react";
import { Image, Pressable, StyleSheet, View } from "react-native";
import * as Linking from "expo-linking";
import { Icon, Text } from "react-native-paper";
import { HB_COLORS } from "@/shared/theme/tokens";
import { buildOsmMosaic } from "./logic";

// OSM 瓦片服务要求请求带能识别出应用的 User-Agent；这里只写通用的应用名，不带门店、账号等信息。
const OSM_TILE_HEADERS = { "User-Agent": "HB-Staff-App/1.0 (device agent map)" };
const OSM_COPYRIGHT_URL = "https://www.openstreetmap.org/copyright";
const MAP_HEIGHT = 200;

export function OsmMap({
  latitude,
  longitude,
  accuracyMeters,
  label,
  accessibilityLabel,
  attribution,
  tileErrorText,
  loadErrorText,
}: {
  latitude: number;
  longitude: number;
  accuracyMeters: number | null;
  /** 左上角的说明（最新一条的时间与精度）。 */
  label: string;
  accessibilityLabel: string;
  attribution: string;
  tileErrorText: string;
  loadErrorText: string;
}) {
  const [width, setWidth] = useState(0);
  const [failedTiles, setFailedTiles] = useState<string[]>([]);
  const mosaic = useMemo(
    () => (width > 0
      ? buildOsmMosaic({ latitude, longitude, accuracyMeters, viewportWidth: width, viewportHeight: MAP_HEIGHT })
      : null),
    [latitude, longitude, accuracyMeters, width],
  );

  // 换了位置就重新统计失败的瓦片。
  useEffect(() => {
    setFailedTiles([]);
  }, [mosaic?.zoom, latitude, longitude]);

  const allFailed = Boolean(mosaic && mosaic.tiles.length > 0 && failedTiles.length >= mosaic.tiles.length);
  // 精度圈太大时只画到视口两倍大小，避免巨型视图。
  const radius = mosaic ? Math.min(mosaic.accuracyRadius, Math.max(width, MAP_HEIGHT) * 2) : 0;

  return (
    <View>
      <View
        style={styles.viewport}
        onLayout={(event) => setWidth(Math.round(event.nativeEvent.layout.width))}
        accessible
        accessibilityRole="image"
        accessibilityLabel={accessibilityLabel}
      >
        {mosaic ? (
          <View
            pointerEvents="none"
            style={[
              styles.mosaic,
              { left: mosaic.offsetLeft, top: mosaic.offsetTop, width: mosaic.tileSize * 3, height: mosaic.tileSize * 3 },
            ]}
          >
            {mosaic.tiles.map((tile) => (
              <Image
                key={tile.key}
                source={{ uri: tile.url, headers: OSM_TILE_HEADERS }}
                style={{ position: "absolute", left: tile.left, top: tile.top, width: mosaic.tileSize, height: mosaic.tileSize }}
                onError={() => setFailedTiles((current) => (current.includes(tile.key) ? current : [...current, tile.key]))}
              />
            ))}
          </View>
        ) : null}
        {radius > 4 ? (
          <View
            pointerEvents="none"
            style={[
              styles.accuracy,
              { width: radius * 2, height: radius * 2, borderRadius: radius, left: width / 2 - radius, top: MAP_HEIGHT / 2 - radius },
            ]}
          />
        ) : null}
        {/* 图钉的尖端对准视口中心（即定位点）。 */}
        <View pointerEvents="none" style={[styles.pin, { left: width / 2 - 16, top: MAP_HEIGHT / 2 - 31 }]}>
          <Icon source="map-marker" size={32} color={HB_COLORS.danger} />
        </View>
        <View pointerEvents="none" style={styles.chip}>
          <Text style={styles.chipText} numberOfLines={1}>{label}</Text>
        </View>
        <Pressable
          accessibilityRole="link"
          accessibilityLabel={attribution}
          hitSlop={6}
          onPress={() => void Linking.openURL(OSM_COPYRIGHT_URL).catch(() => undefined)}
          style={styles.attribution}
        >
          <Text style={styles.attributionText}>{attribution}</Text>
        </Pressable>
      </View>
      {failedTiles.length > 0 ? (
        <Text style={styles.error}>{allFailed ? loadErrorText : tileErrorText}</Text>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  viewport: { height: MAP_HEIGHT, overflow: "hidden", backgroundColor: "#EEF1EA" },
  mosaic: { position: "absolute" },
  accuracy: { position: "absolute", backgroundColor: "rgba(22,119,255,0.16)", borderWidth: 1.5, borderColor: "rgba(22,119,255,0.5)" },
  pin: { position: "absolute", width: 32, height: 32 },
  chip: {
    position: "absolute",
    left: 10,
    top: 10,
    maxWidth: "80%",
    paddingVertical: 4,
    paddingHorizontal: 9,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: HB_COLORS.outline,
    backgroundColor: "rgba(252,252,253,0.96)",
  },
  chipText: { fontSize: 12, lineHeight: 16, fontWeight: "600", color: HB_COLORS.textPrimary },
  attribution: { position: "absolute", right: 0, bottom: 0, paddingHorizontal: 6, paddingVertical: 2, backgroundColor: "rgba(255,255,255,0.8)" },
  attributionText: { fontSize: 10, lineHeight: 14, color: "#475467" },
  error: { paddingHorizontal: 14, paddingTop: 6, fontSize: 12.5, lineHeight: 18, color: HB_COLORS.warning },
});
